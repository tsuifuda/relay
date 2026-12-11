import { p256 } from "@noble/curves/nist.js";
import { hexToBytes } from "@noble/curves/utils.js";
import { isSubject } from "../access.mjs";
import { codeFor } from "../threshold/enrollment.mjs";

const id = v => typeof v === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(v);
const random = prefix => prefix + crypto.randomUUID();
const fields = (body,list) => body && !Array.isArray(body) &&
  Object.keys(body).length === list.length && list.every(k => Object.hasOwn(body,k));
const point = v => {
  if (typeof v !== "string" || !/^04[0-9a-f]{128}$/.test(v)) throw Error("Invalid public point");
  return p256.Point.fromBytes(hexToBytes(v));
};
const result = (status,value) => Response.json(value,{status,headers:{"cache-control":"no-store"}});
const error = (status,key) => result(status,{error:key});
const state = db => db.prepare("SELECT * FROM sharing_management WHERE slot=1").first();

export async function managedSharingSettings(env) {
  if (env.ENABLE_SHARING_MANAGEMENT !== "1") return env;
  const row = await state(env.SHARING_DB);
  if (!row) return null;
  return { ...env, SHARING_VAULT_ID:row.vault_id, SHARING_EPOCH:String(row.epoch),
    SHARING_OWNER_SUBJECT:row.owner_subject, SHARING_OWNER_DEVICE:row.owner_device,
    SHARING_SETUP_ONLY:row.reference ? undefined : "1", SHARING_ACTIVE_REFERENCE:row.reference ?? undefined,
    SHARING_OWNER_PROOF:row.owner_proof ?? undefined, SHARING_RECOVERY_DEVICE:row.recovery_device ?? undefined };
}

export async function manageSharing(db, action, body, actor, enrollment) {
  const cfg = await state(db);
  if (action==="status" && fields(body,[])) {
    const rows = cfg ? (await db.prepare("SELECT device_id,subject,proof_key,recipient_key,revoked_at FROM sharing_device WHERE vault_id=? ORDER BY device_id LIMIT 100")
      .bind(cfg.vault_id).all()).results : [];
    const matches=new Map();
    if(enrollment)for(let i=0;i<rows.length;i+=50){
      const names=await enrollment.recipients(cfg.vault_id,rows.slice(i,i+50).map(d=>d.device_id),true).catch(()=>[]);
      for(const d of names)matches.set(d.device_id,d);
    }
    const devices=await Promise.all(rows.map(async d=>{
      const r=matches.get(d.device_id);
      const displayName=r?.subject===d.subject&&r.proof_key===d.proof_key&&r.delivery_key===d.recipient_key?r.display_name:null;
      return {device_id:d.device_id,subject:d.subject,revoked_at:d.revoked_at,displayName,code:await codeFor(d.proof_key).catch(()=>null)};
    }));
    return result(200,{ phase:!cfg?"new":!cfg.reference?"setup":cfg.recovery_device?"recovery":"active",
      ...(cfg ? { vaultId:cfg.vault_id, epoch:cfg.epoch, ownerSubject:cfg.owner_subject, ownerDevice:cfg.owner_device,
        recoveryDevice:cfg.recovery_device, recoveryReady:cfg.recovery_ready===1, devices } : {} ) });
  }
  if (action==="begin" && (fields(body,[])||fields(body,["ownerSubject"]))) {
    if(cfg) return error(409,"already_started");
    const owner = body.ownerSubject ?? actor;
    if(!isSubject(owner)) return error(400,"invalid_owner");
    const v = random("vault-"), d = random("device-");
    const inserted=await db.prepare("INSERT INTO sharing_management(slot,vault_id,owner_subject,owner_device,updated_by) VALUES(1,?,?,?,?) ON CONFLICT DO NOTHING RETURNING vault_id")
      .bind(v,owner,d,actor).first();
    return inserted?result(201,{vaultId:v,ownerSubject:owner,ownerDevice:d}):error(409,"already_started");
  }
  if(!cfg) return error(409,"setup_required");
  if(action==="activate" && fields(body,["reference","ownerSubject","ownerDevice","ownerProof"])){
    if(cfg.reference) return error(409,"already_active");
    const ref=body.reference;
    if(!fields(ref,["vaultId","epoch","publicKey","publicShare","relayPublic"]) || ref.vaultId!==cfg.vault_id ||
      ref.epoch!==cfg.epoch || body.ownerSubject!==cfg.owner_subject || body.ownerDevice!==cfg.owner_device) return error(400,"configuration_mismatch");
    try {
      point(body.ownerProof);
      if(!point(ref.publicShare).add(point(ref.relayPublic)).equals(point(ref.publicKey)))return error(400,"configuration_mismatch");
    }catch{return error(400,"invalid_public_key");}
    const next=await db.prepare(`UPDATE sharing_management SET owner_proof=?, reference=?, revision=revision+1, updated_by=?
      WHERE slot=1 AND revision=? AND reference IS NULL RETURNING vault_id`)
      .bind(body.ownerProof,JSON.stringify(ref),actor,cfg.revision).first();
    return next?result(200,{ok:true}):error(409,"configuration_changed");
  }
  if(action==="reserve" && fields(body,[])){
    if(!cfg.reference || cfg.recovery_device)return error(409,"not_ready");
    const d=random("device-");
    const next=await db.prepare(`UPDATE sharing_management SET recovery_device=?,recovery_ready=0,revision=revision+1,updated_by=?
      WHERE slot=1 AND revision=? AND EXISTS (SELECT 1 FROM sharing_device WHERE vault_id=sharing_management.vault_id
      AND device_id=sharing_management.owner_device AND revoked_at IS NOT NULL) RETURNING recovery_device`)
      .bind(d,actor,cfg.revision).first();
    return next?result(201,{recoveryDevice:d}):error(409,"revoke_owner_first");
  }
  if(action==="promote" && (fields(body,[])||fields(body,["vaultId","epoch","publicKey","ownerSubject","ownerDevice","ownerProof"]))){
    if(!cfg.reference || !cfg.recovery_device)return error(409,"not_ready");
    const ref=JSON.parse(cfg.reference);
    if(fields(body,[])){
      if(cfg.recovery_ready!==1)return error(409,"recovery_not_reported");
      const candidate=await db.prepare("SELECT proof_key FROM sharing_device WHERE vault_id=? AND device_id=? AND subject=? AND revoked_at IS NULL")
        .bind(cfg.vault_id,cfg.recovery_device,cfg.owner_subject).first();
      if(!candidate)return error(409,"unknown_recovery_device");
      body={vaultId:cfg.vault_id,epoch:cfg.epoch,publicKey:ref.publicKey,ownerSubject:cfg.owner_subject,
        ownerDevice:cfg.recovery_device,ownerProof:candidate.proof_key};
    }
    if(body.vaultId!==cfg.vault_id||body.epoch!==cfg.epoch||body.publicKey!==ref.publicKey||
      body.ownerSubject!==cfg.owner_subject||body.ownerDevice!==cfg.recovery_device||body.ownerProof===cfg.owner_proof)return error(400,"configuration_mismatch");
    try{point(body.ownerProof);}catch{return error(400,"invalid_public_key");}
    const changed=await db.prepare(`UPDATE sharing_management SET owner_device=recovery_device,owner_proof=?,recovery_device=NULL,recovery_ready=0,
      revision=revision+1,updated_by=? WHERE slot=1 AND revision=? AND EXISTS (SELECT 1 FROM sharing_device
      WHERE vault_id=sharing_management.vault_id AND device_id=sharing_management.recovery_device
      AND proof_key=? AND subject=sharing_management.owner_subject AND revoked_at IS NULL) RETURNING vault_id`)
      .bind(body.ownerProof,actor,cfg.revision,body.ownerProof).first();
    return changed?result(200,{ok:true}):error(409,"unknown_recovery_device");
  }
  if(action==="revoke" && fields(body,["deviceId"]) && id(body.deviceId)){
    const row=await db.prepare(`UPDATE sharing_device SET revoked_at=? WHERE vault_id=? AND device_id=? AND revoked_at IS NULL
      RETURNING device_id`).bind(Math.floor(Date.now()/1000),cfg.vault_id,body.deviceId).first();
    return row?result(200,{ok:true}):error(409,"device_unavailable");
  }
  return error(400,"invalid_request");
}
