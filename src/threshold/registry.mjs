import { relayManagementEnabled, relayManagedRow } from "./management.mjs";
import { WorkerEntrypoint } from "cloudflare:workers";
import { registerThresholdRecord } from "./contribution.mjs";

// Configure this entrypoint only on the writing backend's service binding.
export class ThresholdRegistry extends WorkerEntrypoint {
  async configuration() {
    if (this.env.ENABLE_THRESHOLD_EXPERIMENT !== "1" || !relayManagementEnabled(this.env)) return null;
    const row = await relayManagedRow(this.env.THRESHOLD_DB);
    if (!row) return null;
    return { vaultId: row.vault_id, epoch: row.epoch, publicKey: row.public_key };
  }
  async register(request) {
    if (this.env.ENABLE_THRESHOLD_EXPERIMENT !== "1") return false;
    const db = this.env.THRESHOLD_DB;
    const vault = relayManagementEnabled(this.env) ? (await relayManagedRow(db))?.vault_id : this.env.THRESHOLD_VAULT_ID;
    return registerThresholdRecord(db, request, vault);
  }
}
