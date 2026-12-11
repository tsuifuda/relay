import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { activateSharingOwner, promoteSharingOwner } from "./sharing-owner-config.mjs";
import { createSharingWorker } from "../src/sharing/worker.mjs";
import { createThresholdWorker } from "../src/threshold/worker.mjs";
import { registerThresholdRecord } from "../src/threshold/contribution.mjs";
import { createThresholdOwnerSetup, prepareThresholdOwnerInstall } from "../packages/passkey-vault-sdk/src/threshold-owner-setup.mjs";
import { createThresholdDeviceProof, signThresholdRequest } from "../packages/passkey-vault-sdk/src/threshold-device.mjs";
import { signThresholdSharingRequest } from "../packages/passkey-vault-sdk/src/threshold-sharing-request.mjs";
import { sealThresholdRecord, openThresholdRecord } from "../packages/passkey-vault-sdk/src/threshold.mjs";

async function memoryDatabase(path, t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(await readFile(new URL(path, import.meta.url), "utf8"));
  return { prepare(sql) {
    const stmt = db.prepare(sql);
    return { bind: (...args) => ({
      first: () => stmt.get(...args) ?? null,
      all: () => ({ results: stmt.all(...args) }),
    }) };
  } };
}

test("offline initial setup and disaster recovery preserve the original data and keep Relay and sharing authority separate", async t => {
  const kit = await createThresholdOwnerSetup("archive"), ref = kit.reference;
  const old = await createThresholdDeviceProof(), replacement = await createThresholdDeviceProof();
  const receiverOld = await createThresholdDeviceProof(), receiverNew = await createThresholdDeviceProof();
  const vaultId = ref.vaultId, epoch = ref.epoch, actor = "owner";
  const origin = "https://sharing.example.invalid", relayOrigin = "https://relay.example.invalid";
  const audience = "1".repeat(64), relayAudience = "2".repeat(64), issuer = "https://test-team.cloudflareaccess.com";
  const auth = await generateKeyPair("RS256");
  const resolveKeys = createLocalJWKSet({ keys: [{ ...await exportJWK(auth.publicKey), alg: "RS256", kid: "test" }] });
  const [owner, outsider, relayAdmin] = await Promise.all([
    [actor,audience], ["other",audience], ["operator",relayAudience],
  ].map(([sub,aud]) => new SignJWT({ type: "app", email: "test@example.invalid" })
    .setSubject(sub).setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({ alg: "RS256", kid: "test" }).sign(auth.privateKey)));
  const worker = createSharingWorker({ resolveKeys });
  const relay = createThresholdWorker({ resolveKeys });
  const relayDb = await memoryDatabase("../migrations-threshold/0001_threshold.sql", t);
  const base = {
    SHARING_ORIGIN: origin, SHARING_ACCESS_TEAM_ORIGIN: issuer, SHARING_ACCESS_AUDIENCE: audience,
    SHARING_DB: await memoryDatabase("../migrations-sharing/0001_device_sharing.sql",t),
    SHARING_REVOKER_SUBJECTS: actor,
  };
  const setupExport = { reference: ref, ownerSubject: actor, ownerDevice: "original", ownerProof: old.proofKey };
  let env = { ...base, SHARING_VAULT_ID: vaultId, SHARING_EPOCH: "1",
    SHARING_OWNER_SUBJECT: actor, SHARING_OWNER_DEVICE: "original", SHARING_SETUP_ONLY: "1" };
  const req = (host, path, token, body) => new Request(host + path, { method: "POST",
    headers: { origin: host, "content-type": "application/json", "cf-access-jwt-assertion": token },
    body: JSON.stringify(body) });
  const sharingCall = (operation, token, body = {}) => worker.fetch(req(origin, "/api/sharing/"+operation, token, body), env);
  const relayEnv = { THRESHOLD_DB: relayDb, THRESHOLD_VAULT_ID: vaultId,
    THRESHOLD_RELAY_SHARE: kit.relaySetup.relaySecret, ENABLE_THRESHOLD_EXPERIMENT: "1",
    ACCESS_TEAM_ORIGIN: issuer, ACCESS_AUDIENCE: relayAudience, RELAY_ACCESS_ORIGIN: relayOrigin, RELAY_APPROVER_SUBJECTS: "operator" };
  const relayCall = (operation, body) => relay.fetch(req(relayOrigin, "/api/threshold/"+operation, relayAdmin, body), relayEnv);
  const signed = (proof, sub, deviceId, action, data = []) => signThresholdSharingRequest(proof.privateKey,
    { origin, subject: sub, deviceId, action, vaultId, epoch, data });
  const enrollment = (proof, receiver, deviceId) => ({ vaultId, deviceId, subject: actor, proofKey: proof.proofKey, deliveryKey: receiver.proofKey });
  const originalRegistration = () => signed(old, actor, "original", "register", [old.proofKey, receiverOld.proofKey]);
  const targets = async (proof, id) => sharingCall("targets", owner, await signed(proof, actor, id, "targets"));
  assert.equal((await (await sharingCall("session", owner)).json()).setupOnly, true);
  assert.equal((await sharingCall("register", owner, await originalRegistration())).status, 403);
  assert.throws(() => activateSharingOwner({ ...setupExport, recoveryKey: kit.recoveryKey }), /Unexpected/);
  const active = activateSharingOwner(setupExport);
  env = { ...base, ...active };
  assert.equal((await sharingCall("register", owner, await originalRegistration())).status, 200);
  assert.equal((await relayCall("devices/approve", enrollment(old, receiverOld, "original"))).status, 200);
  const oldRecord = await sealThresholdRecord(ref.publicKey, "original-record", "更新前の架空ログ");
  assert.ok(await registerThresholdRecord(relayDb, { vaultId, recordId: "original-record", enc: oldRecord.enc }, vaultId));

  assert.equal((await relayCall("devices/revoke", { vaultId, deviceId: "original" })).status, 200);
  assert.equal((await sharingCall("revoke", owner, { vaultId, deviceId: "original" })).status, 200);
  env = { ...env, SHARING_RECOVERY_DEVICE: "replacement" };
  assert.equal((await (await sharingCall("session", owner)).json()).recoveryDevice, "replacement");
  assert.equal((await (await sharingCall("session", outsider)).json()).recoveryDevice, undefined);
  const fields = [replacement.proofKey, receiverNew.proofKey];
  assert.equal((await sharingCall("register", relayAdmin, await signed(replacement, actor, "replacement", "register", fields))).status, 401);
  assert.equal((await sharingCall("register", outsider, await signed(replacement, "other", "replacement", "register", fields))).status, 403);
  assert.equal((await sharingCall("register", owner, await signed(replacement, actor, "replacement", "register", fields))).status, 200);
  assert.equal((await relayCall("devices/approve", enrollment(replacement, receiverNew, "replacement"))).status, 200);
  assert.equal((await targets(replacement,"replacement")).status, 403);
  assert.equal((await sharingCall("delivery", owner, await signed(replacement, actor, "replacement", "delivery"))).status, 403);
  await assert.rejects(prepareThresholdOwnerInstall(ref, kit.backup, "0".repeat(64), () => assert.fail()));
  let local;
  const install = await prepareThresholdOwnerInstall(ref, kit.backup, kit.recoveryKey, bytes => { local = Buffer.from(bytes); });
  t.after(() => local?.fill(0));
  await install.install();
  const promotion = { vaultId, epoch, publicKey: ref.publicKey,
    ownerSubject: actor, ownerDevice: "replacement", ownerProof: replacement.proofKey };
  for (const altered of [{ epoch: 2 }, { publicKey: ref.relayPublic }, { ownerDevice: "original" }, { ownerProof: old.proofKey }]) {
    assert.throws(() => promoteSharingOwner(env, { ...promotion, ...altered }));
  }
  const next = promoteSharingOwner(env, promotion);
  assert.equal(next.SHARING_ACTIVE_REFERENCE, active.SHARING_ACTIVE_REFERENCE);
  env = { ...base, ...next };
  assert.equal((await targets(old,"original")).status,403);
  assert.equal((await targets(replacement,"replacement")).status,200);
  const contribution = await relayCall("contribute", await signThresholdRequest(replacement.privateKey, {
    subject: actor, vaultId, epoch, deviceId: "replacement", recordId: "original-record", enc: oldRecord.enc,
    now: Math.floor(Date.now() / 1000),
  }));
  // Simulate the replacement browser identity separately from the Relay operator.
  assert.equal(contribution.status, 403);
  const reader = await new SignJWT({type:"app",email:"owner@example.invalid"}).setSubject(actor)
    .setIssuer(issuer).setAudience(relayAudience).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({alg:"RS256",kid:"test"}).sign(auth.privateKey);
  const response = await relay.fetch(req(relayOrigin,"/api/threshold/contribute",reader,
    await signThresholdRequest(replacement.privateKey,{subject:actor,vaultId,epoch,deviceId:"replacement",
      recordId:"original-record",enc:oldRecord.enc,now:Math.floor(Date.now()/1000)})),relayEnv);
  assert.equal(response.status,200);
  assert.equal(await openThresholdRecord(ref.publicKey,"original-record",oldRecord,local.toString("hex"),
    (await response.json()).contribution),"更新前の架空ログ");
});
