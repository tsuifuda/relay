// Optional authentication for the isolated validation Worker only.
// The issuer's private key stays on the independently managed Mac gateway.
import { base64url, importJWK, jwtVerify } from "jose";
import { isSubject } from "../access.mjs";

export const stagingHeader = "x-passkey-vault-stage-assertion";
const routes = new Set([
  "/api/threshold/session", "/api/threshold/contribute",
  "/api/threshold/devices/approve", "/api/threshold/devices/revoke",
]);
const text = new TextEncoder();

export async function stagingDigest(payload) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", text.encode(JSON.stringify(payload)))));
}

export async function stagingIdentity(request, env, config, body, now = Math.floor(Date.now() / 1000)) {
  const path = new URL(request.url).pathname, token = request.headers.get(stagingHeader);
  if (env.THRESHOLD_STAGING_GATEWAY !== "1" || !routes.has(path) || !token || token.length > 4096) return null;
  try {
    const publicJwk = JSON.parse(env.THRESHOLD_STAGING_GATEWAY_PUBLIC_JWK);
    if (publicJwk.kty !== "EC" || publicJwk.crv !== "P-256" || typeof publicJwk.d !== "undefined") return null;
    const key = await importJWK(publicJwk, "ES256");
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["ES256"], issuer: "passkey-vault-staging-gateway", audience: config.origin,
      typ: "passkey-vault-staging+jwt", requiredClaims: ["iat", "exp", "sub"], currentDate: new Date(now * 1000),
    });
    if (!isSubject(payload.sub) || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
        payload.iat > now + 3 || payload.exp > payload.iat + 30 || payload.exp <= payload.iat ||
        payload.path !== path || payload.vault !== env.THRESHOLD_VAULT_ID ||
        payload.digest !== await stagingDigest(body)) return null;
    const subjects = new Set((env.THRESHOLD_STAGING_GATEWAY_SUBJECTS ?? "").split(",").filter(isSubject));
    if (!subjects.has(payload.sub)) return null;
    // Never let the validation gateway revoke or approve any identity
    // outside this test's explicitly configured synthetic population.
    if ((path.endsWith("/approve") || path.endsWith("/revoke")) &&
        !/^lab-[a-f0-9]{32}$/.test(body?.deviceId ?? "")) return null;
    if (path.endsWith("/approve") && !subjects.has(body?.subject)) return null;
    return { subject: payload.sub, canApprove: config.approvers.has(payload.sub) };
  } catch { return null; }
}
