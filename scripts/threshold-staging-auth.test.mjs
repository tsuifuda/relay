import { test } from "node:test";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair } from "jose";
import { stagingIdentity } from "../src/threshold/staging-client-auth.mjs";
import { createStagingRelayClient } from "./staging-relay-client.mjs";

test("staging client signs only supported operations and never derives a Relay identity from the request body", async () => {
  const origin = "https://relay.example.invalid", now = 1000, vault = "fake-vault";
  const pair = await generateKeyPair("ES256");
  const env = { THRESHOLD_VAULT_ID: vault, THRESHOLD_STAGING_GATEWAY: "1",
    THRESHOLD_STAGING_GATEWAY_PUBLIC_JWK: JSON.stringify(await exportJWK(pair.publicKey)),
    THRESHOLD_STAGING_GATEWAY_SUBJECTS: "lab-a,lab-b" };
  const config = { origin, approvers: new Set(["lab-a"]) };
  const make = opts => createStagingRelayClient({ relayOrigin: origin, vault, privateKey: pair.privateKey,
    accessId: "test-edge-id", accessSecret: "test-edge-secret", now: () => now, ...opts });
  const captured = [];
  const client = make({ fetcher: async (url, init) => { captured.push(new Request(url, init)); return Response.json({ok:true}); } });
  await client("session", {}, "lab-b");
  const session = captured.pop();
  assert.equal(session.headers.get("cf-access-client-id"), "test-edge-id");
  assert.equal(session.headers.get("cf-access-client-secret"), "test-edge-secret");
  assert.deepEqual(await stagingIdentity(session, env, config, {}, now), { subject: "lab-b", canApprove: false });
  assert.equal(await stagingIdentity(session, env, config, { subject: "lab-a" }, now), null);
  assert.equal(await stagingIdentity(session, env, config, {}, now + 21), null);
  assert.equal(await stagingIdentity(session, { ...env, THRESHOLD_STAGING_GATEWAY: "0" }, config, {}, now), null);
  await assert.rejects(client("browser-restore/finish", {}, "lab-a"));
  const outside = { subject: "other", deviceId: "lab-" + "a".repeat(32) };
  await client("devices/approve", outside, "lab-a");
  assert.equal(await stagingIdentity(captured.pop(), env, config, outside, now), null);
  const inside = { ...outside, subject: "lab-b" };
  await client("devices/approve", inside, "lab-a");
  assert.deepEqual(await stagingIdentity(captured.pop(), env, config, inside, now), { subject: "lab-a", canApprove: true });
});
