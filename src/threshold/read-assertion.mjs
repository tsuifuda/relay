import { importJWK, jwtVerify, SignJWT } from "jose";
import { isSubject } from "../access.mjs";
import { stagingDigest } from "./staging-client-auth.mjs";

export const readAssertionHeader = "x-passkey-vault-reader";
const typ = "passkey-vault-application-read+jwt";
const paths = new Set(["/api/threshold/session", "/api/threshold/contribute"]);
export async function signApplicationRead({ key, issuer, audience, subject, path, body, now = Math.floor(Date.now()/1000) }) {
  if (!paths.has(path) || !isSubject(subject)) throw Error("Invalid reader request");
  return new SignJWT({ path, digest: await stagingDigest(body) }).setIssuer(issuer).setAudience(audience)
    .setSubject(subject).setIssuedAt(now).setExpirationTime(now + 20)
    .setProtectedHeader({ alg:"ES256", typ }).sign(key);
}

export async function verifyApplicationRead(request,env,body,now=Math.floor(Date.now()/1000)) {
  const token = request.headers.get(readAssertionHeader);
  const url = new URL(request.url);
  if (request.method !== "POST" || !paths.has(url.pathname) || !token || token.length > 4096 ||
      url.origin !== env.RELAY_READER_ORIGIN || url.origin === env.RELAY_ACCESS_ORIGIN ||
      request.headers.get("origin") !== url.origin || request.headers.has("Cf-Access-Jwt-Assertion") ||
      request.headers.has("cookie")) return null;
  try {
    const jwk = JSON.parse(env.RELAY_READER_PUBLIC_JWK);
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || Object.hasOwn(jwk,"d")) return null;
    const { payload } = await jwtVerify(token,await importJWK(jwk,"ES256"),{
      issuer:url.origin,audience:env.RELAY_ACCESS_ORIGIN,typ,algorithms:["ES256"],
      requiredClaims:["iat","exp","sub"],currentDate:new Date(now*1000),
    });
    if (!isSubject(payload.sub) || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
      payload.iat>now+2 || payload.exp-payload.iat>20 || payload.path!==url.pathname ||
      payload.digest!==await stagingDigest(body)) return null;
    return { subject:payload.sub, canApprove:false };
  } catch { return null; }
}
