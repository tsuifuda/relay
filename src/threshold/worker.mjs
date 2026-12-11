import { selectUiLanguage } from "../ui-locales.mjs";
import { pruneEnrollmentRequests, validEnrollmentOrigin } from "./enrollment.mjs";
import { verifyApplicationRead } from "./read-assertion.mjs";
import { stagingHeader, stagingIdentity } from "./staging-client-auth.mjs";
// Separate experimental entry point; not routed by the existing Relay Worker.
import { beginBrowserRestore, finishBrowserRestore, listBrowserRestoreCredentials } from "./browser-restore.mjs";
import { getThresholdDelivery } from "./delivery.mjs";
import { accessConfig, accessIdentity } from "../access.mjs";
import { relayManagementEnabled, relayManagedRow, manageRelay, readManagedShare } from "./management.mjs";
import { managementAsset, managementPeerLink } from "../management-page.mjs";
import { activeThresholdEpoch, approveThresholdDevice, issueThresholdContribution, pruneThresholdNonces, revokeThresholdDevice } from "./contribution.mjs";

const answer = (status, value) => Response.json(value, { status, headers: {
  "cache-control": "no-store", "x-content-type-options": "nosniff",
} });

async function boundedBody(request) {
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
  } finally {
    reader.releaseLock();
  }
}

export function createThresholdWorker({ resolveKeys } = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const prepareRestore = url.pathname === "/api/threshold/browser-restore/options";
      const commitRestore = url.pathname === "/api/threshold/browser-restore/finish";
      const listRestore = url.pathname === "/api/threshold/browser-restore/credentials";
      const restore = env.ENABLE_THRESHOLD_BROWSER_RESTORE === "1" && (prepareRestore || commitRestore || listRestore);
      const delivery = url.pathname === "/api/threshold/delivery";
      const contribution = url.pathname === "/api/threshold/contribute";
      const session = url.pathname === "/api/threshold/session";
      const managed = relayManagementEnabled(env);
      const adminUI = managed && request.method==="GET" && ["/manage","/manage.js","/manage.css"].includes(url.pathname);
      const manageAction = managed && url.pathname.match(/^\/api\/threshold\/manage\/([a-z-]+)$/)?.[1];
      const approve = url.pathname === "/api/threshold/devices/approve";
      const revoke = url.pathname === "/api/threshold/devices/revoke";
      if (env.ENABLE_THRESHOLD_EXPERIMENT !== "1" ||
          (!adminUI && (request.method !== "POST" || !(manageAction || contribution || session || approve || revoke || delivery || restore)))) {
        return answer(404, { error: "not found" });
      }
      try {
        // Reader requests carry only a purpose-bound proof from the
        // application. Never forward its Access session to the Relay.
        const fromApp = managed && env.RELAY_READER_ORIGIN && url.origin === env.RELAY_READER_ORIGIN;
        if (fromApp && !(session || contribution)) return answer(403,{error:"not authorized"});
        const config = accessConfig(env);
        const origin = fromApp ? env.RELAY_READER_ORIGIN : config.origin;
        if (url.origin !== origin || (!adminUI && request.headers.get("origin") !== origin))
          return answer(403,{error:"origin rejected"});
        const viaGateway = request.headers.has(stagingHeader);
        if (viaGateway && managed) return answer(401,{error:"authentication required"});
        if (adminUI) {
          const admin = await accessIdentity(request,config,resolveKeys);
          return admin?.canApprove ? managementAsset(url.pathname,"relay",managementPeerLink(env,"relay",admin),selectUiLanguage(request.headers.get("Accept-Language"))) : answer(admin?403:401,{error:"not authorized"});
        }
        if (viaGateway && env.THRESHOLD_STAGING_GATEWAY !== "1") return answer(401, { error: "authentication required" });
        let actor = viaGateway || fromApp ? null : await accessIdentity(request, config, resolveKeys);
        if (!fromApp && !viaGateway && !actor) return answer(401, { error: "authentication required" });
        let payload;
        try { payload = await boundedBody(request); } catch { return answer(400, { error: "invalid request" }); }
        if (fromApp) actor = await verifyApplicationRead(request,env,payload);
        if (viaGateway) actor = await stagingIdentity(request, env, config, payload);
        if (!actor) return answer(401, { error: "authentication required" });
        if ((manageAction || approve || revoke) && !actor.canApprove) return answer(403, { error: "not authorized" });
        if (manageAction) return await manageRelay(env,manageAction,payload,actor.subject);
        if (managed && approve && validEnrollmentOrigin(env.RELAY_ENROLLMENT_ORIGIN)) {
          return answer(409,{error:"approve_from_enrollment_list"});
        }
        const installed = managed ? await relayManagedRow(env.THRESHOLD_DB) : null;
        const vaultId = managed ? installed?.vault_id : env.THRESHOLD_VAULT_ID;
        if (managed && !vaultId) return answer(409,{error:"relay has not been initialized"});
        if (session) {
          if (!payload || Array.isArray(payload) || typeof payload !== "object" || Object.keys(payload).length) {
            return answer(400, { error: "invalid request" });
          }
          const { epoch } = await activeThresholdEpoch(env.THRESHOLD_DB, vaultId);
          return answer(200, { subject: actor.subject, canApprove: actor.canApprove, epoch });
        }
        const now = Math.floor(Date.now() / 1000);
        if (restore) {
          if (listRestore) return answer(200, { credentials: await listBrowserRestoreCredentials(env.THRESHOLD_DB, {
            vault: vaultId, subject: actor.subject,
          }) });
          const operation = prepareRestore ? beginBrowserRestore : finishBrowserRestore;
          const result = await operation(env.THRESHOLD_DB, {
            origin: env.THRESHOLD_RESTORE_ORIGIN ?? config.origin, vault: vaultId, subject: actor.subject, now, body: payload,
          });
          return result ? answer(200, result) : answer(403, { error: "not authorized" });
        }
        if (delivery) {
          const packet = await getThresholdDelivery(env.THRESHOLD_DB, payload, actor.subject, vaultId, now);
          return packet ? answer(200, packet) : answer(403, { error: "not authorized" });
        }
        if (approve || revoke) {
          const ok = approve
            ? await approveThresholdDevice(env.THRESHOLD_DB, payload, vaultId)
            : await revokeThresholdDevice(env.THRESHOLD_DB, payload, vaultId, now);
          return ok ? answer(200, { ok: true }) : answer(403, { error: "not authorized" });
        }
        const result = await issueThresholdContribution({
          db: env.THRESHOLD_DB, subject: actor.subject, request: payload, now,
          resolveShare: async (vault, epoch) =>
            vault !== vaultId ? null : managed ? readManagedShare(env,installed,epoch)
              : epoch === Number(env.THRESHOLD_RELAY_EPOCH ?? 1) ? env.THRESHOLD_RELAY_SHARE : null,
        });
        return result ? answer(200, result) : answer(403, { error: "not authorized" });
      } catch {
        return answer(500, { error: "threshold relay failed" });
      }
    },
    async scheduled(_controller, env) {
      if (env.ENABLE_THRESHOLD_EXPERIMENT === "1") {
        const now=Math.floor(Date.now()/1000);
        await pruneThresholdNonces(env.THRESHOLD_DB, now);
        if (relayManagementEnabled(env) && validEnrollmentOrigin(env.RELAY_ENROLLMENT_ORIGIN))
          await pruneEnrollmentRequests(env.THRESHOLD_DB,now);
      }
    },
  };
}
export default createThresholdWorker();
