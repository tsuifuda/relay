import { WorkerEntrypoint } from "cloudflare:workers";
import { relayManagedRow, relayManagementEnabled } from "./management.mjs";
import { submitEnrollment, enrollmentStatus, enrollmentRecipients, renameEnrollmentDevice } from "./enrollment.mjs";

// Private named Service Binding. There is no equivalent public Relay endpoint.
export class ThresholdEnrollment extends WorkerEntrypoint {
  async #vault() {
    const env=this.env;
    if(env.ENABLE_THRESHOLD_EXPERIMENT!=="1"||!relayManagementEnabled(env)||!env.RELAY_ENROLLMENT_ORIGIN) return null;
    return (await relayManagedRow(env.THRESHOLD_DB))?.vault_id ?? null;
  }
  async status(vault,device) {
    if(vault!==await this.#vault()) return {state:"unavailable"};
    return enrollmentStatus(this.env.THRESHOLD_DB,vault,device,Math.floor(Date.now()/1000));
  }
  async recipients(vault,ids,includeRevoked) {
    if(vault!==await this.#vault()) return [];
    return enrollmentRecipients(this.env.THRESHOLD_DB,vault,ids,includeRevoked);
  }
  async rename({subject,request}) {
    const vault=await this.#vault();
    if(!vault)return {status:404,error:"enrollment_disabled"};
    return renameEnrollmentDevice(this.env.THRESHOLD_DB,{origin:this.env.RELAY_ENROLLMENT_ORIGIN,
      vault,subject,request,now:Math.floor(Date.now()/1000)});
  }
  async submit({ subject, request }) {
    const env=this.env;
    if (env.ENABLE_THRESHOLD_EXPERIMENT!=="1" || !relayManagementEnabled(env) ||
        !env.RELAY_ENROLLMENT_ORIGIN) return {status:404,error:"enrollment_disabled"};
    const row=await relayManagedRow(env.THRESHOLD_DB);
    if(!row)return {status:409,error:"relay_not_configured"};
    return submitEnrollment(env.THRESHOLD_DB,{ origin:env.RELAY_ENROLLMENT_ORIGIN,vault:row.vault_id,
      subject,request,now:Math.floor(Date.now()/1000) });
  }
}
