// Offline only. This command generates public variable fragments without
// deploying, changing a secret, or reading any recovery backup.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { p256 } from "@noble/curves/nist.js";
import { hexToBytes } from "@noble/curves/utils.js";
const id = value => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const subject = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const exact = (object, names) => {
  if (!object || Object.getPrototypeOf(object) !== Object.prototype ||
      Object.keys(object).length !== names.length || !names.every(name => Object.hasOwn(object, name))) {
    throw Error("Unexpected public configuration fields");
  }
};
function point(value) {
  if (typeof value !== "string" || !/^04[0-9a-f]{128}$/.test(value)) throw Error("Invalid public key");
  return p256.Point.fromBytes(hexToBytes(value));
}
function checkReference(ref) {
  exact(ref, ["vaultId", "epoch", "publicShare", "relayPublic", "publicKey"]);
  if (!id(ref.vaultId) || !Number.isSafeInteger(ref.epoch) || ref.epoch < 1 ||
      !point(ref.publicShare).add(point(ref.relayPublic)).equals(point(ref.publicKey))) throw Error("Invalid public reference");
  return ref;
}
function checkHolder(value) {
  if (!id(value.ownerDevice) || !subject(value.ownerSubject)) throw Error("Invalid sharing owner");
  point(value.ownerProof);
}
function toVars(ref, holder) {
  return {
    SHARING_VAULT_ID: ref.vaultId, SHARING_EPOCH: String(ref.epoch),
    SHARING_ACTIVE_REFERENCE: JSON.stringify(ref), SHARING_OWNER_SUBJECT: holder.ownerSubject,
    SHARING_OWNER_DEVICE: holder.ownerDevice, SHARING_OWNER_PROOF: holder.ownerProof,
  };
}
export function activateSharingOwner(setup) {
  exact(setup, ["reference", "ownerSubject", "ownerDevice", "ownerProof"]);
  const reference = checkReference(setup.reference);
  checkHolder(setup);
  if (reference.epoch !== 1) throw Error("Initial setup requires the first generation");
  return toVars(reference, setup);
}
export function promoteSharingOwner(active, restored) {
  exact(restored, ["vaultId", "epoch", "publicKey", "ownerSubject", "ownerDevice", "ownerProof"]);
  if (active.SHARING_SETUP_ONLY === "1") throw Error("Initial setup must be completed first");
  const reference = checkReference(JSON.parse(active.SHARING_ACTIVE_REFERENCE));
  checkHolder(restored);
  if (active.SHARING_VAULT_ID !== reference.vaultId || active.SHARING_EPOCH !== String(reference.epoch) ||
      restored.vaultId !== reference.vaultId || restored.epoch !== reference.epoch ||
      restored.publicKey !== reference.publicKey || restored.ownerSubject !== active.SHARING_OWNER_SUBJECT ||
      restored.ownerDevice !== active.SHARING_RECOVERY_DEVICE || restored.ownerDevice === active.SHARING_OWNER_DEVICE ||
      restored.ownerProof === active.SHARING_OWNER_PROOF) throw Error("Recovery does not match the active configuration");
  return toVars(reference, restored);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    const read = async name => JSON.parse(await readFile(name, "utf8"));
    const values = mode === "activate" && args.length === 1 ? activateSharingOwner(await read(args[0]))
      : mode === "promote" && args.length === 2 ? promoteSharingOwner((await read(args[0])).vars, await read(args[1])) : null;
    if (!values) throw Error("Use activate <public-setup.json> or promote <active-wrangler.json> <public-recovery.json>");
    console.log(JSON.stringify(values, null, 2));
  } catch (error) {
    // A malformed input may contain secrets. Do not print parser excerpts.
    console.error("Unable to generate public sharing configuration. Check the command and the public input files.");
    process.exitCode = 1;
  }
}
