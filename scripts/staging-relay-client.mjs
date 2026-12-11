import { SignJWT } from "jose";
import { isSubject } from "../src/access.mjs";
import { stagingDigest, stagingHeader } from "../src/threshold/staging-client-auth.mjs";

const routes = new Set(["session", "contribute", "devices/approve", "devices/revoke"]);
export function createStagingRelayClient({ relayOrigin, vault, privateKey, accessId, accessSecret,
  fetcher = globalThis.fetch, now = () => Math.floor(Date.now() / 1000) }) {
  const parsed = new URL(relayOrigin);
  if (parsed.origin !== relayOrigin || parsed.protocol !== "https:" || !privateKey || !accessId || !accessSecret) {
    throw Error("Invalid staging Relay connection");
  }
  return async (route, payload, subject) => {
    if (!routes.has(route) || !isSubject(subject)) throw Error("Invalid staging request");
    const path = "/api/threshold/" + route, timestamp = now();
    const body = structuredClone(payload);
    const assertion = await new SignJWT({ path, vault, digest: await stagingDigest(body) })
      .setProtectedHeader({ alg: "ES256", typ: "passkey-vault-staging+jwt" })
      .setIssuer("passkey-vault-staging-gateway").setAudience(relayOrigin).setSubject(subject)
      .setIssuedAt(timestamp).setExpirationTime(timestamp + 20).sign(privateKey);
    return fetcher(relayOrigin + path, { method: "POST", redirect: "error", cache: "no-store",
      headers: { origin: relayOrigin, "content-type": "application/json", [stagingHeader]: assertion,
        "CF-Access-Client-Id": accessId, "CF-Access-Client-Secret": accessSecret }, body: JSON.stringify(body) });
  };
}
