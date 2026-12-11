import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createThresholdDeviceProof } from "../packages/passkey-vault-sdk/src/threshold-device.mjs";
import { signThresholdSharingRequest } from "../packages/passkey-vault-sdk/src/threshold-sharing-request.mjs";
import { createThresholdDeliverySender, createThresholdReceiver, openThresholdDelivery } from "../packages/passkey-vault-sdk/src/threshold-delivery.mjs";
import { prepareThresholdDeviceShare } from "../packages/passkey-vault-sdk/src/threshold-share-device.mjs";
import { protectThresholdShare } from "../packages/passkey-vault-sdk/src/threshold-unlock.mjs";
import { createThresholdSharingClient } from "../packages/passkey-vault-sdk/src/threshold-sharing-client.mjs";
import { createThresholdShare } from "../packages/passkey-vault-sdk/src/threshold.mjs";

const origin = "https://sharing.example.invalid", issuer = "https://sharing-test.cloudflareaccess.com";
const audience = "a".repeat(64), vaultId = "vault", epoch = 1;
const root = fileURLToPath(new URL("..", import.meta.url));

test("independent sharing requires the pinned sharing device and addresses only the registered recipient", async t => {
  const auth = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(auth.publicKey), alg: "RS256", kid: "sharing" };
  const jwt = (subject, aud = audience) => new SignJWT({ type: "app", email: "fixture@example.invalid" })
    .setProtectedHeader({ alg: "RS256", kid: "sharing" }).setIssuer(issuer).setAudience(aud)
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(auth.privateKey);
  const [ownerToken, readerToken, revokerToken, relayAudienceToken] = await Promise.all([
    jwt("owner"), jwt("reader"), jwt("revoker"), jwt("owner", "b".repeat(64)),
  ]);
  const output = await build({ stdin: { resolveDir: root, contents: `
    import { createSharingWorker } from "./src/sharing/worker.mjs";
    import { createLocalJWKSet } from "jose";
    export default createSharingWorker({ resolveKeys: createLocalJWKSet({ keys: [${JSON.stringify(jwk)}] }) });
  ` }, write: false, bundle: true, format: "esm", platform: "browser" });
  const a = await createThresholdDeviceProof(), b = await createThresholdDeviceProof();
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: "independent-sharing", modules: true, script: output.outputFiles[0].text, compatibilityDate: "2026-12-09",
    d1Databases: ["SHARING_DB"], bindings: {
      SHARING_ORIGIN: origin, SHARING_ACCESS_TEAM_ORIGIN: issuer, SHARING_ACCESS_AUDIENCE: audience,
      SHARING_VAULT_ID: vaultId, SHARING_EPOCH: "1", SHARING_OWNER_SUBJECT: "owner", SHARING_OWNER_DEVICE: "a",
      SHARING_OWNER_PROOF: a.proofKey, SHARING_REVOKER_SUBJECTS: "revoker",
    },
  }] }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("SHARING_DB", "independent-sharing");
  const sql = await readFile(new URL("../migrations-sharing/0001_device_sharing.sql", import.meta.url), "utf8");
  for (const part of sql.trim().split(/;\s*(?=CREATE)/)) await db.prepare(part).run();
  const request = (action, body, token, from = origin) => mf.dispatchFetch(origin + "/api/sharing/" + action, {
    method: "POST", headers: { origin: from, "content-type": "application/json", "Cf-Access-Jwt-Assertion": token },
    body: JSON.stringify(body),
  });
  const sign = (key, subject, deviceId, action, data = [], generation = epoch) =>
    signThresholdSharingRequest(key.privateKey, { origin, subject, action, vaultId, deviceId, epoch: generation, data });
  const credentials = i => ({ get: async ({ publicKey }) => {
    assert.equal(publicKey.userVerification, "required");
    return { getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(32).fill(i).buffer } } }) };
  } });
  const owner = { vaultId, deviceId: "a", epoch, credentialId: Uint8Array.of(1) };
  const reader = { vaultId, deviceId: "b", epoch, credentialId: Uint8Array.of(2) };
  const ownerKey = await createThresholdReceiver(owner, credentials(7));
  const readerKey = await createThresholdReceiver(reader, credentials(8));
  const registerA = await sign(a, "owner", "a", "register", [a.proofKey, ownerKey.recipientPublic]);
  const registerB = await sign(b, "reader", "b", "register", [b.proofKey, readerKey.recipientPublic]);
  assert.equal((await request("register", registerA, relayAudienceToken)).status, 401);
  assert.equal((await request("register", registerA, ownerToken, "https://relay.example.invalid")).status, 403);
  assert.equal((await request("register", registerA, ownerToken)).status, 200);
  assert.equal((await request("register", registerB, readerToken)).status, 200);
  assert.equal((await request("targets", await sign(b, "reader", "b", "targets"), readerToken)).status, 403);
  const askB = () => sign(b, "reader", "b", "delivery");
  assert.equal((await request("delivery", await askB(), readerToken)).status, 403, "registration does not deliver a share");
  const targets = await request("targets", await sign(a, "owner", "a", "targets"), ownerToken);
  assert.equal(targets.status, 200);
  const [target] = (await targets.json()).targets;
  assert.deepEqual(target, { vaultId, deviceId: "b", epoch, subject: "reader", recipientPublic: readerKey.recipientPublic });
  const share = createThresholdShare(), sender = await createThresholdDeliverySender();
  const secured = await protectThresholdShare(owner, share.secret, credentials(7));
  const packet = await prepareThresholdDeviceShare({ ...owner, publicShare: share.publicShare },
    secured, target, sender.keyPair)(credentials(7));
  const fields = [packet.deviceId, packet.recipientPublic, sender.publicKey, packet.newPublicShare, packet.enc, packet.ct];
  assert.equal((await request("share", await sign(a, "owner", "a", "share", fields, 2), ownerToken)).status, 400);
  const grant = await sign(a, "owner", "a", "share", fields);
  assert.equal((await request("share", grant, ownerToken)).status, 200);
  assert.equal((await request("share", grant, ownerToken)).status, 200, "identical retry is idempotent");
  const response = await request("delivery", await askB(), readerToken);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const ready = await response.json();
  assert.equal(await openThresholdDelivery(reader, readerKey, ready.packet, ready.sender, credentials(8)), share.secret);
  const readerClient = createThresholdSharingClient({ origin, devices: {
    prepareSharingSigner: async () => ({ enrollment: [b.proofKey, readerKey.recipientPublic],
      sign: (scope, action, data) => signThresholdSharingRequest(b.privateKey, { ...scope, vaultId, deviceId: "b", action, data }) }),
    prepareDelivery: async () => ({ applyAndUnlock: (packet, sender, provider) =>
      openThresholdDelivery(reader, readerKey, packet, sender, provider) }),
  }, fetcher: (url, input) => request(url.split("/").at(-1), JSON.parse(input.body), readerToken) });
  assert.deepEqual(await readerClient.register(reader), { registered: true });
  assert.equal(await (await readerClient.prepareReceive(reader))(credentials(8)), share.secret);
  assert.equal((await request("revoke", { vaultId, deviceId: "b" }, revokerToken)).status, 200);
  assert.equal((await request("delivery", await askB(), readerToken)).status, 403);
  assert.equal((await request("register", registerB, readerToken)).status, 403);
  assert.equal((await request("share", grant, ownerToken)).status, 403);
});
