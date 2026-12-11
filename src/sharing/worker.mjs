import { selectUiLanguage } from "../ui-locales.mjs";
// Independent origin, credentials and database. Never bind this worker to
// a Relay database, a Relay scalar, a recovery key or a device scalar.
import { accessConfig, accessIdentity, isSubject } from "../access.mjs";
import { manageSharing, managedSharingSettings } from "./management.mjs";
import { managementAsset, managementPeerLink } from "../management-page.mjs";
import { p256 } from "@noble/curves/nist.js";
import { hexToBytes } from "@noble/curves/utils.js";

const id = value => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const hex = (value, bytes) => typeof value === "string" && value.length === 2 * bytes && /^[0-9a-f]+$/.test(value);
const encoder = new TextEncoder();
const answer = (status, data) => Response.json(data, { status, headers: {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
} });
const actions = new Set(["register", "targets", "share", "delivery", "recovery-ready", "relay-enroll", "relay-status", "relay-name"]);

function point(value) {
  if (!hex(value, 65) || !value.startsWith("04")) throw Error("Invalid point");
  return p256.Point.fromBytes(hexToBytes(value)).toBytes(false);
}

async function boundedJson(request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw Error();
  const reader = request.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      size += value.length;
      if (size > 4096) { await reader.cancel(); throw Error(); }
      body += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

function settings(env) {
  const access = accessConfig({ ACCESS_TEAM_ORIGIN: env.SHARING_ACCESS_TEAM_ORIGIN,
    ACCESS_AUDIENCE: env.SHARING_ACCESS_AUDIENCE, RELAY_ACCESS_ORIGIN: env.SHARING_ORIGIN,
    RELAY_APPROVER_SUBJECTS: env.SHARING_REVOKER_SUBJECTS });
  const vault = env.SHARING_VAULT_ID, epoch = Number(env.SHARING_EPOCH);
  const owner = env.SHARING_OWNER_SUBJECT, seed = env.SHARING_OWNER_DEVICE;
  const pinnedProof = env.SHARING_OWNER_PROOF;
  if (!env.SHARING_DB || !id(vault) || !Number.isSafeInteger(epoch) || epoch < 1 ||
      !isSubject(owner) || !id(seed)) throw Error("Missing independent sharing configuration");
  const setupOnly = env.SHARING_SETUP_ONLY === "1";
  const recoveryDevice = env.SHARING_RECOVERY_DEVICE;
  if (recoveryDevice !== undefined && (!id(recoveryDevice) || recoveryDevice === seed || setupOnly ||
      !env.SHARING_ACTIVE_REFERENCE)) throw Error("Invalid independent recovery configuration");
  if (setupOnly && (epoch !== 1 || env.SHARING_ACTIVE_REFERENCE || pinnedProof)) {
    throw Error("Setup mode cannot be used on an initialized vault");
  }
  if (!setupOnly) point(pinnedProof);
  let reference;
  if (env.SHARING_ACTIVE_REFERENCE) {
    const data = JSON.parse(env.SHARING_ACTIVE_REFERENCE);
    if (data.vaultId !== vault || data.epoch !== epoch ||
        !p256.Point.fromBytes(point(data.publicShare)).add(p256.Point.fromBytes(point(data.relayPublic)))
          .equals(p256.Point.fromBytes(point(data.publicKey)))) throw Error("Invalid recovery reference");
    const { publicShare, relayPublic, publicKey } = data;
    reference = { vaultId: vault, epoch, publicShare, relayPublic, publicKey };
  }
  return { access, vault, epoch, owner, seed, pinnedProof, reference, setupOnly, recoveryDevice, db: env.SHARING_DB };
}

function valid(p, action, config, now) {
  return p?.action === action && p.vaultId === config.vault && p.epoch === config.epoch && id(p.deviceId) &&
    Array.isArray(p.data) && (action==="relay-enroll"?[2,3].includes(p.data.length):
      p.data.length===({register:2,share:6,targets:0,delivery:0,"recovery-ready":0,"relay-status":0,"relay-name":1})[action]) &&
    hex(p.nonce, 32) && hex(p.signature, 64) && Number.isSafeInteger(p.expiresAt) &&
    p.expiresAt > now && p.expiresAt <= now + 60;
}

async function verify(proof, origin, subject, p) {
  try {
    const key = await crypto.subtle.importKey("raw", point(proof), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const message = encoder.encode(JSON.stringify(["passkey-vault/independent-sharing/v1", origin, subject,
      p.action, p.vaultId, p.deviceId, p.epoch, p.nonce, p.expiresAt, p.data]));
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, hexToBytes(p.signature), message);
  } catch { return false; }
}

const byDevice = (db, vault, device) => db.prepare(`
  SELECT device_id, subject, proof_key, recipient_key, revoked_at
  FROM sharing_device WHERE vault_id=? AND device_id=?
`).bind(vault, device).first();

function appLink(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.href === value
      ? url.href : undefined;
  } catch { return undefined; }
}
const adminSubjects = value => new Set(value?.split(",").map(s=>s.trim()).filter(isSubject) ?? []);

export function createSharingWorker({ resolveKeys, now = () => Math.floor(Date.now() / 1000) } = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const action = url.pathname.match(/^\/api\/sharing\/([a-z-]+)$/)?.[1];
      const management = env.ENABLE_SHARING_MANAGEMENT === "1";
      const manageAction = management && url.pathname.match(/^\/api\/sharing\/manage\/([a-z]+)$/)?.[1];
      const adminUI = management && request.method === "GET" && ["/manage","/manage.js","/manage.css"].includes(url.pathname);
      const ui = request.method === "GET" && ["/devices", "/devices.js", "/devices.css"].includes(url.pathname);
      if (!adminUI && !manageAction && !ui && (request.method !== "POST" || (!actions.has(action) && action !== "revoke" && action !== "session"))) {
        return answer(404, { error: "not found" });
      }
      try {
        if (adminUI || manageAction) {
          const access = accessConfig({ ACCESS_TEAM_ORIGIN:env.SHARING_ACCESS_TEAM_ORIGIN,ACCESS_AUDIENCE:env.SHARING_ACCESS_AUDIENCE,
            RELAY_ACCESS_ORIGIN:env.SHARING_ORIGIN,RELAY_APPROVER_SUBJECTS:env.SHARING_ADMIN_SUBJECTS });
          if(url.origin!==access.origin || (!adminUI && (request.method!=="POST" || request.headers.get("origin")!==access.origin)))
            return answer(403,{error:"origin rejected"});
          const admin = await accessIdentity(request,access,resolveKeys);
          if(!admin?.canApprove)return answer(admin?403:401,{error:"not authorized"});
          if (env.SHARING_OWNER_PROOF || env.SHARING_ACTIVE_REFERENCE) return answer(409,{error:"legacy configuration is active"});
          if (adminUI) return managementAsset(url.pathname,"sharing",managementPeerLink(env,"sharing",admin),selectUiLanguage(request.headers.get("Accept-Language")));
          let p;try {p=await boundedJson(request);}catch{return answer(400,{error:"invalid request"});}
          return await manageSharing(env.SHARING_DB,manageAction,p,admin.subject,env.RELAY_ENROLLMENT);
        }
        const managed = await managedSharingSettings(env);
        if (!managed) return answer(409,{error:"sharing has not been initialized"});
        const config = settings(managed);
        const { access, vault, epoch, owner, seed, pinnedProof, reference, setupOnly, recoveryDevice, db } = config;
        if (url.origin !== access.origin || (!ui && request.headers.get("origin") !== access.origin)) {
          return answer(403, { error: "origin rejected" });
        }
        const actor = await accessIdentity(request, access, resolveKeys);
        if (!actor) return answer(401, { error: "authentication required" });
        if (ui) {
          if (!env.SHARING_ASSETS) return answer(404, { error: "not found" });
          const language=url.pathname==="/devices"?selectUiLanguage(request.headers.get("Accept-Language")):null;
          if (language) url.pathname = language==="ja"?"/devices-ja.html":"/devices.html";
          const asset = await env.SHARING_ASSETS.fetch(new Request(url, { method: "GET" }));
          if (!asset.ok) return answer(404, { error: "not found" });
          return new Response(asset.body, { headers: {
            "Content-Type": asset.headers.get("content-type") ?? "application/octet-stream",
            ...(language?{"Content-Language":language,"Vary":"Accept-Language"}:{}),
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          } });
        }
        let p;
        try { p = await boundedJson(request); } catch { return answer(400, { error: "invalid request" }); }

        if (action === "session") {
          if (!p || Array.isArray(p) || typeof p !== "object" || Object.keys(p).length !== 0) {
            return answer(400, { error: "invalid request" });
          }
          return answer(200, { vaultId: vault, subject: actor.subject, epoch,
            setupOnly,
            canManage: management && adminSubjects(env.SHARING_ADMIN_SUBJECTS).has(actor.subject),
            canRequestRecovery: management && !!recoveryDevice && actor.subject === owner,
            relayEnrollment: management && !!env.RELAY_ENROLLMENT,
            appUrl: appLink(env.SHARING_APP_URL),
            ...(actor.subject === owner ? { ownerDevice: seed, recoveryDevice, reference } : {}) });
        }
        if (setupOnly) return answer(403, { error: "sharing has not been configured" });
        // This operator can remove access; they cannot initiate sharing or
        // change the pinned seed. Re-enrollment always uses a different ID.
        if (action === "revoke") {
          if (!actor.canApprove || p?.vaultId !== vault || !id(p.deviceId)) return answer(403, { error: "not authorized" });
          const row = await db.prepare(`UPDATE sharing_device SET revoked_at=?
            WHERE vault_id=? AND device_id=? AND revoked_at IS NULL RETURNING device_id`)
            .bind(now(), vault, p.deviceId).first();
          return row ? answer(200, { ok: true }) : answer(403, { error: "not authorized" });
        }
        if (!valid(p, action, config, now())) return answer(400, { error: "invalid request" });
        const row = await byDevice(db, vault, p.deviceId);
        if (action === "register") {
          const [proof, recipient] = p.data;
          try { point(proof); point(recipient); } catch { return answer(400, { error: "invalid key" }); }
          if (p.deviceId === recoveryDevice && actor.subject !== owner) return answer(403, { error: "not authorized" });
          if ((p.deviceId === seed || proof === pinnedProof) &&
              !(p.deviceId === seed && proof === pinnedProof && actor.subject === owner)) {
            return answer(403, { error: "not authorized" });
          }
          if (!await verify(proof, access.origin, actor.subject, p)) return answer(403, { error: "not authorized" });
          if (row) return row.subject === actor.subject && row.proof_key === proof &&
            row.recipient_key === recipient && row.revoked_at === null
            ? answer(200, { registered: true }) : answer(403, { error: "not authorized" });
          const added = await db.prepare(`INSERT INTO sharing_device(vault_id,device_id,subject,proof_key,recipient_key)
            VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING device_id`)
            .bind(vault, p.deviceId, actor.subject, proof, recipient).first();
          return added ? answer(200, { registered: true }) : answer(409, { error: "registration conflict" });
        }

        if (!row || row.revoked_at !== null || row.subject !== actor.subject ||
            !await verify(row.proof_key, access.origin, actor.subject, p)) return answer(403, { error: "not authorized" });
        if (action === "relay-status") {
          if (!management || !env.RELAY_ENROLLMENT) return answer(404,{error:"enrollment_disabled"});
          const state=await env.RELAY_ENROLLMENT.status(vault,{deviceId:row.device_id,subject:actor.subject,
            proofKey:row.proof_key,recipientPublic:row.recipient_key});
          return answer(200,state);
        }
        if (action === "relay-enroll" || action === "relay-name") {
          if (!management || !env.RELAY_ENROLLMENT ||
            (action==="relay-enroll"&&(p.data[0]!==row.proof_key || p.data[1]!==row.recipient_key)))
            return answer(403,{error:"invalid_enrollment"});
          const { vaultId,deviceId,epoch,nonce,expiresAt,data,signature }=p;
          const payload={subject:actor.subject,request:{action,vaultId,deviceId,epoch,nonce,expiresAt,data,signature}};
          const result=action==="relay-name"?await env.RELAY_ENROLLMENT.rename(payload):await env.RELAY_ENROLLMENT.submit(payload);
          return result?.state ? answer(result.status,{state:result.state,displayName:result.displayName})
            : answer(result?.status ?? 503,{error:result?.error ?? "enrollment_unavailable"});
        }
        if (action === "recovery-ready") {
          if (!management || p.deviceId !== recoveryDevice || actor.subject !== owner) return answer(403, { error: "not authorized" });
          // This confirms the registered candidate identified itself.
          // Only the independent administrator can promote it; this is not
          // a remote proof of possession of a recovery key or plaintext.
          const updated = await db.prepare("UPDATE sharing_management SET recovery_ready=1 WHERE slot=1 AND vault_id=? AND epoch=? AND recovery_device=? AND owner_subject=? RETURNING recovery_device")
            .bind(vault,epoch,p.deviceId,actor.subject).first();
          return updated ? answer(200,{pendingApproval:true}) : answer(409,{error:"recovery changed"});
        }
        if (action === "delivery") {
          if (p.deviceId === recoveryDevice) return answer(403, { error: "not authorized" });
          // Recheck recipient and source state in the same statement.
          const packet = await db.prepare(`SELECT d.device_id, d.sender_key, d.recipient_key, d.device_public, d.enc, d.ct
            FROM sharing_delivery d
            JOIN sharing_device recipient ON recipient.vault_id=d.vault_id AND recipient.device_id=d.device_id
            JOIN sharing_device source ON source.vault_id=d.vault_id AND source.device_id=d.source_id
            WHERE d.vault_id=? AND d.device_id=? AND d.epoch=? AND recipient.recipient_key=d.recipient_key
              AND recipient.revoked_at IS NULL AND source.revoked_at IS NULL`).bind(vault, p.deviceId, epoch).first();
          return packet ? answer(200, { sender: packet.sender_key,
            packet: { vaultId: vault, deviceId: packet.device_id, epoch, recipientPublic: packet.recipient_key,
              newPublicShare: packet.device_public, enc: packet.enc, ct: packet.ct } })
            : answer(403, { error: "not authorized" });
        }
        // In the initial product, only the independently pinned owner device
        // may share. Receiving data does not confer sharing permission.
        if (actor.subject !== owner || p.deviceId !== seed || row.proof_key !== pinnedProof) {
          return answer(403, { error: "not authorized" });
        }
        if (action === "targets") {
          const { results } = await db.prepare(`SELECT r.device_id,r.subject,r.recipient_key,r.proof_key FROM sharing_device r
            WHERE r.vault_id=? AND r.device_id<>? AND r.device_id<>? AND r.revoked_at IS NULL AND NOT EXISTS
              (SELECT 1 FROM sharing_delivery d WHERE d.vault_id=r.vault_id AND d.device_id=r.device_id AND d.epoch=?)
            ORDER BY r.device_id LIMIT 50`).bind(vault, seed, recoveryDevice ?? seed, epoch).all();
          const approved=management&&env.RELAY_ENROLLMENT&&results.length
            ?new Map((await env.RELAY_ENROLLMENT.recipients(vault,results.map(r=>r.device_id))).map(r=>[r.device_id,r])):null;
          return answer(200, { targets: results.flatMap(r=>{
            const a=approved?.get(r.device_id);
            if(approved&&(!a||a.subject!==r.subject||a.proof_key!==r.proof_key||a.delivery_key!==r.recipient_key))return [];
            return [{vaultId:vault,deviceId:r.device_id,subject:r.subject,epoch,proofKey:r.proof_key,
              recipientPublic:r.recipient_key,...(a?.display_name?{displayName:a.display_name}:{})}];
          }) });
        }

        const [device, recipient, sender, sharePublic, enc, ct] = p.data;
        if (!id(device) || device === seed || device === recoveryDevice || !hex(ct, 48)) return answer(400, { error: "invalid packet" });
        try { [recipient, sender, sharePublic, enc].forEach(point); } catch { return answer(400, { error: "invalid packet" }); }
        if(management&&env.RELAY_ENROLLMENT){
          const target=await byDevice(db,vault,device);
          const approved=(await env.RELAY_ENROLLMENT.recipients(vault,[device]))[0];
          if(!target||!approved||target.subject!==approved.subject||target.proof_key!==approved.proof_key||
            target.recipient_key!==recipient||recipient!==approved.delivery_key) return answer(403,{error:"recipient_not_approved"});
        }
        const delivered = await db.prepare(`INSERT INTO sharing_delivery
            (vault_id,device_id,epoch,source_id,sender_key,recipient_key,device_public,enc,ct)
          SELECT r.vault_id,r.device_id,?,s.device_id,?,?,?,?,?
          FROM sharing_device r JOIN sharing_device s ON s.vault_id=r.vault_id AND s.device_id=?
          WHERE r.vault_id=? AND r.device_id=? AND r.recipient_key=? AND r.revoked_at IS NULL
            AND s.revoked_at IS NULL AND s.proof_key=? AND s.subject=?
          ON CONFLICT(vault_id,device_id,epoch) DO UPDATE SET ct=excluded.ct
          WHERE sharing_delivery.source_id=excluded.source_id AND sharing_delivery.sender_key=excluded.sender_key
            AND sharing_delivery.recipient_key=excluded.recipient_key AND sharing_delivery.device_public=excluded.device_public
            AND sharing_delivery.enc=excluded.enc AND sharing_delivery.ct=excluded.ct
          RETURNING device_id`)
          .bind(epoch, sender, recipient, sharePublic, enc, ct, seed, vault, device, recipient, pinnedProof, owner).first();
        return delivered ? answer(200, { delivered: true }) : answer(403, { error: "not authorized" });
      } catch { return answer(500, { error: "sharing service failed" }); }
    },
  };
}
export default createSharingWorker();
