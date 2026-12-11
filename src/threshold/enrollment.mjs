import { isSubject } from "../access.mjs";
import { p256 } from "@noble/curves/nist.js";
import { bytesToHex, hexToBytes } from "@noble/curves/utils.js";
import { activeThresholdEpoch } from "./contribution.mjs";

const id = value => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const hex = (value,bytes) => typeof value === "string" && value.length === 2*bytes && /^[0-9a-f]+$/.test(value);
const text = new TextEncoder();
const windowSeconds = 600, maxPerSubject = 5, maxPending = 100, ttl = 86400;
export function validEnrollmentOrigin(value) {
  if (typeof value !== "string") return false;
  try { const url=new URL(value); return url.origin===value && url.protocol==="https:"; }
  catch { return false; }
}
function point(value) {
  if (!hex(value,65) || !value.startsWith("04")) throw Error("Invalid point");
  return p256.Point.fromBytes(hexToBytes(value)).toBytes(false);
}
export async function codeFor(proof) {
  const digest = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256",point(proof))));
  return digest.slice(0,12).match(/.{4}/g).join("-").toUpperCase();
}
export async function pruneEnrollmentRequests(db,now) {
  await db.prepare("DELETE FROM threshold_enrollment_request WHERE expires_at<=? OR rejected_at<=?")
    .bind(now,now-windowSeconds).run();
}

// Only the bound sharing Worker can provide the authenticated subject and email.
// The device signature is independently checked here against the pinned origin.
// No request from this interface can approve, revoke or obtain any share.
export async function submitEnrollment(db,{origin,vault,subject,email,request,now}) {
  const p=request;
  if (!validEnrollmentOrigin(origin) || !id(vault) || !isSubject(subject) ||
    typeof email!=="string" || email.length>254 || !/^[^\s@]+@[^\s@]+$/.test(email) ||
    !p || p.action!=="relay-enroll" || p.vaultId!==vault || !id(p.deviceId) ||
    !Number.isSafeInteger(p.epoch) || p.epoch<1 || !Array.isArray(p.data) || p.data.length!==2 ||
    !hex(p.nonce,32) || !hex(p.signature,64) || !Number.isSafeInteger(p.expiresAt) ||
    p.expiresAt<=now || p.expiresAt>now+60) return {status:403,error:"invalid_enrollment"};
  const [proof,delivery]=p.data;
  try {
    point(delivery);
    const key=await crypto.subtle.importKey("raw",point(proof),{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
    const message=text.encode(JSON.stringify(["passkey-vault/independent-sharing/v1",origin,subject,
      p.action,vault,p.deviceId,p.epoch,p.nonce,p.expiresAt,p.data]));
    if (!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key,hexToBytes(p.signature),message)) {
      return {status:403,error:"invalid_enrollment"};
    }
  } catch { return {status:403,error:"invalid_enrollment"}; }
  if ((await activeThresholdEpoch(db,vault)).epoch!==p.epoch) return {status:409,error:"generation_changed"};
  const seen=await db.prepare("SELECT nonce FROM threshold_enrollment_request WHERE vault_id=? AND nonce=?")
    .bind(vault,p.nonce).first();
  if(seen)return {status:409,error:"duplicate_request"};
  const registered=await db.prepare("SELECT subject,proof_key,delivery_key,revoked_at FROM threshold_device WHERE vault_id=? AND device_id=?")
    .bind(vault,p.deviceId).first();
  if (registered) return registered.subject===subject && registered.proof_key===proof &&
    registered.delivery_key===delivery && registered.revoked_at===null ? {status:200,state:"approved"}
    : {status:403,error:"device_unavailable"};

  await pruneEnrollmentRequests(db,now);
  await db.prepare("DELETE FROM threshold_enrollment_request WHERE vault_id=? AND device_id=? AND epoch<?")
    .bind(vault,p.deviceId,p.epoch).run();
  const existing=await db.prepare(`SELECT subject, proof_key, delivery_key, nonce, rejected_at
    FROM threshold_enrollment_request WHERE vault_id=? AND device_id=?`).bind(vault,p.deviceId).first();
  if(existing){
    if(existing.nonce===p.nonce)return {status:409,error:"duplicate_request"};
    return existing.subject===subject && existing.proof_key===proof && existing.delivery_key===delivery
      ? {status:200,state:existing.rejected_at===null?"pending":"rejected"} : {status:403,error:"device_unavailable"};
  }
  const stored=await db.prepare(`INSERT INTO threshold_enrollment_request
      (id,vault_id,epoch,device_id,subject,email,proof_key,delivery_key,nonce,created_at,expires_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM threshold_device WHERE vault_id=? AND device_id=?)
      AND COALESCE((SELECT epoch FROM threshold_vault_epoch WHERE vault_id=?),1)=?
      AND (SELECT COUNT(*) FROM threshold_enrollment_request WHERE vault_id=? AND subject=? AND created_at>?)<?
      AND (SELECT COUNT(*) FROM threshold_enrollment_request e WHERE e.vault_id=? AND e.rejected_at IS NULL AND e.expires_at>?
        AND NOT EXISTS (SELECT 1 FROM threshold_device d WHERE d.vault_id=e.vault_id AND d.device_id=e.device_id))<?
    ON CONFLICT DO NOTHING RETURNING id`)
    .bind(crypto.randomUUID(),vault,p.epoch,p.deviceId,subject,email,proof,delivery,p.nonce,now,now+ttl,
      vault,p.deviceId,vault,p.epoch,vault,subject,now-windowSeconds,maxPerSubject,vault,now,maxPending).first();
  return stored ? {status:201,state:"pending"} : {status:429,error:"enrollment_limited"};
}

// These reads are only available to the private sharing Worker binding.
export async function enrollmentStatus(db,vault,{deviceId,subject,proofKey,recipientPublic},now) {
  if (!id(vault)||!id(deviceId)||!isSubject(subject)||!hex(proofKey,65)||!hex(recipientPublic,65)) return "unavailable";
  const registered=await db.prepare("SELECT subject,proof_key,delivery_key,revoked_at FROM threshold_device WHERE vault_id=? AND device_id=?")
    .bind(vault,deviceId).first();
  if(registered) return registered.subject===subject&&registered.proof_key===proofKey&&registered.delivery_key===recipientPublic&&
    registered.revoked_at===null?"approved":"unavailable";
  const pending=await db.prepare(`SELECT subject,proof_key,delivery_key,rejected_at FROM threshold_enrollment_request
    WHERE vault_id=? AND device_id=? AND expires_at>? AND (rejected_at IS NULL OR rejected_at>?)
    AND epoch=COALESCE((SELECT epoch FROM threshold_vault_epoch WHERE vault_id=?),1)`)
    .bind(vault,deviceId,now,now-windowSeconds,vault).first();
  if(!pending)return "not_requested";
  return pending.subject===subject&&pending.proof_key===proofKey&&pending.delivery_key===recipientPublic
    ? pending.rejected_at===null?"pending":"rejected" : "unavailable";
}
export async function enrollmentRecipients(db,vault,ids){
  if(!id(vault)||!Array.isArray(ids)||ids.length>50||!ids.every(id)||!ids.length)return [];
  const {results}=await db.prepare(`SELECT device_id,subject,proof_key,delivery_key,enrollment_email FROM threshold_device
    WHERE vault_id=? AND revoked_at IS NULL AND device_id IN (${ids.map(()=>"?").join(",")})`).bind(vault,...ids).all();
  return results;
}

export async function pendingEnrollments(db,vault,now) {
  await pruneEnrollmentRequests(db,now);
  const {results} = await db.prepare(`SELECT e.id,e.subject,e.email,e.device_id,e.proof_key,e.expires_at
    FROM threshold_enrollment_request e WHERE e.vault_id=? AND e.rejected_at IS NULL AND e.expires_at>?
    AND e.epoch=COALESCE((SELECT epoch FROM threshold_vault_epoch WHERE vault_id=e.vault_id),1)
    AND NOT EXISTS (SELECT 1 FROM threshold_device d WHERE d.vault_id=e.vault_id AND d.device_id=e.device_id)
    ORDER BY e.created_at ASC, e.id ASC LIMIT 100`).bind(vault,now).all();
  return Promise.all(results.map(async r=>({id:r.id,subject:r.subject,email:r.email,deviceId:r.device_id,
    code:await codeFor(r.proof_key),expiresAt:r.expires_at})));
}

export async function decideEnrollment(db,action,vault,requestId,now,code) {
  if (!id(vault) || !id(requestId)) return false;
  if (action === "reject-enrollment") return !!await db.prepare(`UPDATE threshold_enrollment_request SET rejected_at=?
    WHERE id=? AND vault_id=? AND expires_at>? AND rejected_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM threshold_device d WHERE d.vault_id=threshold_enrollment_request.vault_id
      AND d.device_id=threshold_enrollment_request.device_id) RETURNING id`).bind(now,requestId,vault,now).first();
  if (action !== "approve-enrollment")return false;
  const row=await db.prepare("SELECT proof_key FROM threshold_enrollment_request WHERE id=? AND vault_id=?")
    .bind(requestId,vault).first();
  if (!row || await codeFor(row.proof_key)!==code)return false;
  return !!await db.prepare(`INSERT INTO threshold_device(vault_id,device_id,subject,proof_key,delivery_key,enrollment_email)
    SELECT vault_id,device_id,subject,proof_key,delivery_key,email FROM threshold_enrollment_request
    WHERE id=? AND vault_id=? AND proof_key=? AND expires_at>? AND rejected_at IS NULL
      AND epoch=COALESCE((SELECT epoch FROM threshold_vault_epoch WHERE vault_id=?),1)
    ON CONFLICT DO NOTHING RETURNING device_id`).bind(requestId,vault,row.proof_key,now,vault).first();
}
