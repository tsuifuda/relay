import { codeFor, decideEnrollment, pendingEnrollments, validEnrollmentOrigin } from "./enrollment.mjs";
import { p256 } from "@noble/curves/nist.js";
import { bytesToHex,hexToBytes } from "@noble/curves/utils.js";
const point = value => typeof value === "string" && /^04[0-9a-f]{128}$/.test(value);
const id = value => typeof value === "string" && /^vault-[a-f0-9-]{36}$/.test(value);
const response = (status,data) => Response.json(data,{status,headers:{"cache-control":"no-store"}});
const err = (status,error) => response(status,{error});
const encoder=new TextEncoder();
const aad = row => encoder.encode(JSON.stringify(["passkey-vault/relay-management/v1",row.vault_id,row.epoch,row.public_key]));
export const relayManagementEnabled = env => env.ENABLE_THRESHOLD_MANAGEMENT === "1";
export const relayManagedRow = db => db.prepare("SELECT * FROM threshold_management WHERE slot=1").first();
async function keyFor(value) {
  if(typeof value!=="string"||!/^[0-9a-f]{64}$/.test(value))throw Error("Missing management wrapping key");
  const bytes=hexToBytes(value);
  try { return await crypto.subtle.importKey("raw",bytes,{name:"AES-GCM"},false,["encrypt","decrypt"]); }
  finally { bytes.fill(0); }
}
export async function readManagedShare(env,row,epoch) {
  if(!row || row.epoch!==epoch)return null;
  const key=await keyFor(env.THRESHOLD_MANAGEMENT_KEY);
  const share=new Uint8Array(await crypto.subtle.decrypt({
    name:"AES-GCM",iv:hexToBytes(row.iv),additionalData:aad(row),
  },key,hexToBytes(row.sealed_share)));
  try { return bytesToHex(share); } finally { share.fill(0); }
}
export async function manageRelay(env,action,p,actor,now=Math.floor(Date.now()/1000)){
  const storageReady=typeof env.THRESHOLD_MANAGEMENT_KEY==="string"&&/^[0-9a-f]{64}$/.test(env.THRESHOLD_MANAGEMENT_KEY);
  const db=env.THRESHOLD_DB;
  if(action==="status" && p && !Array.isArray(p) && Object.keys(p).length===0){
    const row=await relayManagedRow(db);
    const devices=row?(await db.prepare("SELECT device_id,subject,revoked_at,proof_key,enrollment_email FROM threshold_device WHERE vault_id=? ORDER BY device_id LIMIT 100")
      .bind(row.vault_id).all()).results:[];
    const enrollmentEnabled=validEnrollmentOrigin(env.RELAY_ENROLLMENT_ORIGIN);
    const pending=row&&enrollmentEnabled?await pendingEnrollments(db,row.vault_id,now):[];
    return response(200,{phase:row?"active":"new",vaultId:row?.vault_id,epoch:row?.epoch,storageReady,devices:await Promise.all(devices.map(async ({proof_key,enrollment_email,...d})=>({
      ...d,email:enrollment_email,code:await codeFor(proof_key).catch(()=>null),
    }))),
      enrollmentEnabled,pending});
  }
  if(action==="approve-enrollment"||action==="reject-enrollment"){
    if(!validEnrollmentOrigin(env.RELAY_ENROLLMENT_ORIGIN))return err(404,"enrollment_disabled");
    const row=await relayManagedRow(db);
    if(!row || !p || Array.isArray(p) || Object.keys(p).sort().join(",")!==
      (action==="approve-enrollment"?"code,requestId":"requestId"))return err(400,"invalid_request");
    const ok=await decideEnrollment(db,action,row.vault_id,p.requestId,now,p.code);
    return ok?response(200,{ok:true}):err(409,"enrollment_unavailable");
  }
  if(action!=="install"||!p||Array.isArray(p)||Object.keys(p).length!==4||!id(p.vaultId)||p.epoch!==1||
    !point(p.publicKey)||typeof p.relaySecret!=="string"||!/^[0-9a-f]{64}$/.test(p.relaySecret))return err(400,"invalid_configuration");
  if (env.THRESHOLD_VAULT_ID || env.THRESHOLD_RELAY_SHARE || await relayManagedRow(db)) return err(409,"already_configured");
  if (!storageReady) return err(409,"storage_key_missing");
  const secret=hexToBytes(p.relaySecret);
  try{
    try {
      const pub=p256.Point.fromBytes(hexToBytes(p.publicKey));
      if(pub.equals(p256.Point.fromBytes(p256.getPublicKey(secret,false))))return err(400,"invalid_configuration");
    }catch{return err(400,"invalid_configuration");}
    const row={vault_id:p.vaultId,epoch:p.epoch,public_key:p.publicKey};
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await keyFor(env.THRESHOLD_MANAGEMENT_KEY);
    const sealed=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(row)},key,secret);
    const next=await db.prepare(`INSERT INTO threshold_management(slot,vault_id,epoch,public_key,sealed_share,iv,installed_by)
      VALUES(1,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING vault_id`).bind(p.vaultId,p.epoch,p.publicKey,
      bytesToHex(new Uint8Array(sealed)),bytesToHex(iv),actor).first();
    return next?response(201,{vaultId:p.vaultId,epoch:p.epoch}):err(409,"already_configured");
  }finally{secret.fill(0);}
}
