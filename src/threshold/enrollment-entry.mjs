import { WorkerEntrypoint } from "cloudflare:workers";
import { relayManagedRow, relayManagementEnabled } from "./management.mjs";
import { submitEnrollment, enrollmentStatus, enrollmentRecipients } from "./enrollment.mjs";

// Private named Service Binding. There is no equivalent public Relay endpoint.
export class ThresholdEnrollment extends WorkerEntrypoint {
  async #vault() {
    const env=this.env;
    if(env.ENABLE_THRESHOLD_EXPERIMENT!=="1"||!relayManagementEnabled(env)||!env.RELAY_ENROLLMENT_ORIGIN) return null;
    return (await relayManagedRow(env.THRESHOLD_DB))?.vault_id ?? null;
  }
  async status(vault,device) {
    if(vault!==await this.#vault()) return "unavailable";
    return enrollmentStatus(this.env.THRESHOLD_DB,vault,device,Math.floor(Date.now()/1000));
  }
  async recipients(vault,ids) {
    if(vault!==await this.#vault()) return [];
    return enrollmentRecipients(this.env.THRESHOLD_DB,vault,ids);
  }
  async submit({ subject, email, request }) {
    const env=this.env;
    if (env.ENABLE_THRESHOLD_EXPERIMENT!=="1" || !relayManagementEnabled(env) ||
        !env.RELAY_ENROLLMENT_ORIGIN) return {status:404,error:"enrollment_disabled"};
    const row=await relayManagedRow(env.THRESHOLD_DB);
    if(!row)return {status:409,error:"relay_not_configured"};
    return submitEnrollment(env.THRESHOLD_DB,{ origin:env.RELAY_ENROLLMENT_ORIGIN,vault:row.vault_id,
      subject,email,request,now:Math.floor(Date.now()/1000) });
  }
}
