import { localizeMarkup } from "../src/ui-locales.mjs";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { build } from "esbuild";
import { createLocalJWKSet, exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { createSharingWorker } from "../src/sharing/worker.mjs";
import { createStagingRelayClient } from "./staging-relay-client.mjs";
import { createThresholdDeviceProof } from "../packages/passkey-vault-sdk/src/threshold-device.mjs";

const [input, portArg] = process.argv.slice(2);
const origin = new URL(input).origin;
const port = Number(portArg);
if (input !== origin || !/^https:\/\/[a-z0-9.-]+\.ts\.net:[0-9]+$/.test(origin) || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw Error("Expected private Tailscale HTTPS origin and a loopback port");
}
const base = resolve(".wrangler/threshold-verify"), secret = base + "/private/";
const json = async file => JSON.parse(await readFile(file, "utf8"));
const [config, key, access, { reference, backup, recoveryKey }, records] = await Promise.all([
  json(base + "/wrangler.json"), json(secret + "gateway.jwk"), json(secret + "access.json"),
  json(secret + "kit.json"), json(secret + "records.json"),
]);
const relayOrigin = process.env.STAGING_RELAY_ORIGIN;
const vault = "verify-vault", owner = "lab-a", reader = "lab-b", epoch = 1;
if (config.name !== "passkey-vault-threshold-verify" || config.vars.RELAY_ACCESS_ORIGIN !== relayOrigin ||
    config.vars.THRESHOLD_VAULT_ID !== vault || reference.vaultId !== vault) throw Error("Not the staging Relay");
const relay = createStagingRelayClient({ relayOrigin, vault,
  privateKey: await importJWK(key.privateJwk, "ES256"), accessId: access.id, accessSecret: access.secret });
for (const subject of [owner, reader]) {
  const r = await relay("session", {}, subject);
  if (!r.ok) throw Error("Staging Relay session unavailable: " + r.status);
  const session = await r.json();
  if (session.subject !== subject || session.canApprove !== (subject === owner) || session.epoch !== epoch) {
    throw Error("Staging Relay session mismatch");
  }
}
const ownersFile = secret + "owner.json";
let pin;
try { pin = await json(ownersFile); } catch (e) {
  if (e.code !== "ENOENT") throw e;
  pin = { id: "lab-" + randomBytes(16).toString("hex") };
  await writeFile(ownersFile, JSON.stringify(pin), { flag: "wx", mode: 0o600 });
}
const db = new DatabaseSync(secret + "trusted-sharing.sqlite");
const dbApi = { prepare: sql => {
  const stmt = db.prepare(sql);
  return { bind: (...p) => ({ first: () => stmt.get(...p) ?? null, all: () => ({ results: stmt.all(...p) }) }) };
} };
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sharing_device'").get()) {
  db.exec(await readFile("migrations-sharing/0001_device_sharing.sql", "utf8"));
}
db.exec("CREATE TABLE IF NOT EXISTS verify_approval(device TEXT PRIMARY KEY)");
const issuer = "https://verification-test.cloudflareaccess.com";
const audience = randomBytes(32).toString("hex");
const auth = await generateKeyPair("RS256");
const publicJwk = { ...await exportJWK(auth.publicKey), alg: "RS256", kid: "verify" };
const worker = createSharingWorker({ resolveKeys: createLocalJWKSet({ keys: [publicJwk] }) });
const jwt = subject => new SignJWT({ type: "app", email: subject + "@example.invalid" })
  .setProtectedHeader({ alg: "RS256", kid: "verify" }).setIssuer(issuer).setAudience(audience)
  .setSubject(subject).setIssuedAt().setExpirationTime("1m").sign(auth.privateKey);
const placeholder = (await createThresholdDeviceProof()).proofKey;
const labId = id => typeof id === "string" && /^lab-[0-9a-f]{32}$/.test(id);
const extra = '<script defer src="/devices.js"></script><script defer src="/verify.js"></script>';
const html = (await readFile("src/sharing/ui/index.html", "utf8"))
  .replace('<script defer src="/devices.js"></script>', extra)
  .replace("</main>", '<section><h2>Cloudflare接続の検証</h2><div id="verifyKit" hidden><button id="verifyLoadKit">検証用ファイルと復旧コードを入力</button></div><div id="verifyAdmin" hidden><select id="verifyDevices"></select><button id="verifyApprove" disabled>Relayで端末を承認</button></div><button id="verifyCheck">ログの状態を確認</button><button id="verifyOpen" disabled>架空ログを開く</button><output role="status" id="verifyStatus"></output></section></main>');
const devicesSrc = resolve("src/sharing/ui/devices.mjs");
const assets = {
  "/devices.html": ["text/html; charset=utf-8", localizeMarkup(html,"en")],
  "/devices-ja.html": ["text/html; charset=utf-8", html],
  "/devices.css": ["text/css", await readFile("src/sharing/ui/devices.css", "utf8")],
};
const bundle = async opts => (await build({ bundle: true, platform: "browser", format: "iife", write: false, ...opts })).outputFiles[0].text;
const devicesText = await readFile(devicesSrc, "utf8");
if (!devicesText.includes("crypto.randomUUID()")) throw Error("Device generation changed");
assets["/devices.js"] = ["text/javascript", await bundle({ stdin: {
  contents: devicesText.replace('crypto.randomUUID()', '("lab-" + crypto.randomUUID().replaceAll("-", ""))'),
  resolveDir: resolve(devicesSrc, ".."), loader: "js",
} })];
assets["/verify.js"] = ["text/javascript", await bundle({ entryPoints: ["scripts/staging-verify-ui.mjs"] })];
const respond = (status, data) => Response.json(data, { status });
const asAsset = item => new Response(item[1], { headers: { "content-type": item[0] } });
const startup = new Map([owner, reader].map(role => [randomBytes(24).toString("hex"), role]));
const cookies = new Map();
const expiresAt = Date.now() + 2 * 60 * 60 * 1000;
const entryPage = '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Passkey Vault 検証</title><script defer src="/__start.js"></script><main><h1>Passkey Vault 検証</h1><button id="enter">端末管理を開く</button><p role="status" id="status"></p></main>';
const entryJs = `const button = document.getElementById("enter");
button.onclick = async () => {
  button.disabled = true;
  const status = document.getElementById("status");
  try {
    const code = location.hash.slice(1);
    if (!code) throw Error("検証用リンクを開き直してください。");
    const reply = await fetch("/__start", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }), redirect: "error" });
    if (!reply.ok) throw Error("リンクが期限切れか無効です。");
    location.replace("/devices");
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
};`;
function handleBridge(path, subject, p) {
  if (path === "status") {
    const pending = subject === owner ? db.prepare("SELECT device_id FROM sharing_device WHERE vault_id=? AND revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM verify_approval WHERE device=device_id)").all(vault).map(r => r.device_id) : [];
    return respond(200, { subject, vaultId: vault, publicKey: reference.publicKey, records, pending });
  }
  if (subject !== owner) return respond(403, {});
  if (path === "kit") return respond(200, { backup, recoveryKey });
  if (path !== "approve" || !labId(p.deviceId)) return respond(400, {});
  return approve(p.deviceId);
}
async function approve(id) {
  const r = db.prepare("SELECT * FROM sharing_device WHERE vault_id=? AND device_id=? AND revoked_at IS NULL").get(vault,id);
  if (!r) return respond(403, {});
  const result = await relay("devices/approve", { vaultId: vault, deviceId: id, subject: r.subject,
    proofKey: r.proof_key, deliveryKey: r.recipient_key }, owner);
  if (!result.ok) return respond(result.status, {});
  db.prepare("INSERT OR IGNORE INTO verify_approval(device) VALUES (?)").run(id);
  return respond(200, { ok: true });
}
async function relayResponse(path, payload, subject) {
  const upstream = await relay(path, payload, subject);
  return respond(upstream.status, await upstream.json());
}
let pinning = false;
async function handle(req) {
  const path = new URL(req.url, origin).pathname;
  if (req.method === "GET" && path === "/__start") {
    return new Response(entryPage, { headers: { "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" } });
  }
  if (req.method === "GET" && path === "/__start.js") {
    return new Response(entryJs, { headers: { "content-type": "text/javascript; charset=utf-8" } });
  }
  if (req.method === "GET" && path.startsWith("/__start/")) {
    return new Response("以前のリンクです。新しい検証リンクを開いてください。", {
      status: 410, headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (req.method === "POST" && path === "/__start") {
    if (req.headers.origin !== origin || req.headers["content-type"] !== "application/json") return respond(403, {});
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 256) return respond(413, {});
    }
    let code;
    try { code = JSON.parse(raw)?.code; } catch { return respond(400, {}); }
    const role = Date.now() < expiresAt && typeof code === "string" && startup.get(code);
    if (!role) return respond(403, { error: "Invalid or expired link" });
    const sid = randomBytes(32).toString("hex");
    if (cookies.size > 1000) return respond(429, {});
    cookies.set(sid, role);
    return new Response(null, { status: 204, headers: {
      "set-cookie": "__Host-pvv=" + sid + "; Path=/; Secure; HttpOnly; SameSite=Strict",
    } });
  }
  const sid = req.headers.cookie?.match(/(?:^|;\s*)__Host-pvv=([a-f0-9]{64})(?:;|$)/)?.[1];
  const subject = Date.now() < expiresAt && cookies.get(sid);
  if (!subject) return respond(401, { error: "Use the device link" });
  if (req.method === "GET" && path === "/verify.js") return asAsset(assets[path]);
  let raw, p;
  if (req.method === "POST") {
    if (req.headers.origin !== origin || req.headers["content-type"] !== "application/json") return respond(403, {});
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      if ((size += chunk.length) > 4096) return respond(413, {});
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks);
    try { p = JSON.parse(raw); } catch { return respond(400, {}); }
    if (!p || Array.isArray(p) || typeof p !== "object") return respond(400, {});
    if (path.startsWith("/__verify/")) return handleBridge(path.slice(10), subject, p);
    if (path === "/api/threshold/session") return relayResponse("session", p, subject);
    if (path === "/api/threshold/contribute") return relayResponse("contribute", p, subject);
  } else if (req.method !== "GET") return respond(405, {});
  const request = new Request(origin + path, { method: req.method, body: raw, headers: {
    ...(raw ? { origin, "content-type": "application/json" } : {}), ...(req.headers["accept-language"] ? {"accept-language":req.headers["accept-language"]} : {}), "cf-access-jwt-assertion": await jwt(subject),
  } });
  const initial = !pin.proof && subject === owner && path === "/api/sharing/register" && p?.deviceId === pin.id &&
    typeof p.data?.[0] === "string" && /^04[0-9a-f]{128}$/.test(p.data[0]);
  if (initial && pinning) return respond(409, {});
  if (initial) pinning = true;
  try {
    const out = await worker.fetch(request, {
      SHARING_DB: dbApi, SHARING_ORIGIN: origin, SHARING_ACCESS_TEAM_ORIGIN: issuer, SHARING_ACCESS_AUDIENCE: audience,
      SHARING_VAULT_ID: vault, SHARING_EPOCH: String(epoch), SHARING_OWNER_SUBJECT: owner, SHARING_OWNER_DEVICE: pin.id,
      SHARING_OWNER_PROOF: pin.proof ?? (initial ? p.data[0] : placeholder), SHARING_ACTIVE_REFERENCE: JSON.stringify(reference),
      SHARING_ASSETS: { fetch: req => assets[new URL(req.url).pathname] ? asAsset(assets[new URL(req.url).pathname]) : respond(404,{}) },
    });
    if (out.ok && initial) {
      pin.proof = p.data[0];
      await writeFile(ownersFile, JSON.stringify(pin), { mode: 0o600 });
    }
    return out;
  } finally { if (initial) pinning = false; }
}
const server = createServer(async (req, res) => {
  const reply = await handle(req).catch(() => respond(500, { error: "Verification request failed" }));
  const headers = Object.fromEntries(reply.headers);
  res.writeHead(reply.status, { ...headers, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff" });
  res.end(Buffer.from(await reply.arrayBuffer()));
});
server.listen(port,"127.0.0.1", async () => {
  await writeFile(secret + "links.json", JSON.stringify(Object.fromEntries([...startup].map(([code, role]) => [role, origin + "/__start#" + code]))), { mode: 0o600 });
  console.log("Verification server is listening");
});
