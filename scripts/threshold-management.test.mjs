import assert from "node:assert/strict";
import { build } from "esbuild";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { renameEnrollmentDevice, enrollmentRecipients, enrollmentStatus, submitEnrollment, pendingEnrollments, decideEnrollment } from "../src/threshold/enrollment.mjs";
import { createSharingWorker } from "../src/sharing/worker.mjs";
import { signApplicationRead, readAssertionHeader } from "../src/threshold/read-assertion.mjs";
import { createThresholdWorker } from "../src/threshold/worker.mjs";
import { registerThresholdRecord } from "../src/threshold/contribution.mjs";
import { relayManagedRow } from "../src/threshold/management.mjs";
import { createThresholdOwnerSetup, prepareThresholdOwnerInstall } from "../packages/passkey-vault-sdk/src/threshold-owner-setup.mjs";
import { createThresholdDeviceProof, signThresholdRequest } from "../packages/passkey-vault-sdk/src/threshold-device.mjs";
import { signThresholdSharingRequest } from "../packages/passkey-vault-sdk/src/threshold-sharing-request.mjs";
import { sealThresholdRecord, openThresholdRecord } from "../packages/passkey-vault-sdk/src/threshold.mjs";

async function database(t,kind,files){
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  for(const file of files) db.exec(await readFile(new URL("../migrations-"+kind+"/"+file,import.meta.url),"utf8"));
  return [db,{prepare(sql){
    const s=db.prepare(sql);
    const run=(...args)=>({first:()=>s.get(...args)??null,all:()=>({results:s.all(...args)}),run:()=>s.run(...args)});
    return {...run(),bind:run};
  }}];
}
test("separate Access administrators can initialize and recover a vault via management APIs without config redeploy",async t=>{
  const [sharingSql,SHARING_DB]=await database(t,"sharing",["0001_device_sharing.sql","0002_management.sql","0003_recovery_request.sql"]);
  const [relaySql,THRESHOLD_DB]=await database(t,"threshold",["0001_threshold.sql","0002_management.sql","0003_enrollment_requests.sql","0004_device_enrollment_identity.sql","0005_device_display_name.sql"]);
  const issuer="https://separate-admins.cloudflareaccess.com", sOrigin="https://sharing.example.invalid",
    rOrigin="https://relay.example.invalid",sAud="1".repeat(64),rAud="2".repeat(64);
  const pair=await generateKeyPair("RS256"), keys=createLocalJWKSet({keys:[{...await exportJWK(pair.publicKey),kid:"test",alg:"RS256"}]});
  const token=(sub,aud)=>new SignJWT({type:"app",email:"fixture@example.invalid"}).setSubject(sub)
    .setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime("5m").setProtectedHeader({alg:"RS256",kid:"test"}).sign(pair.privateKey);
  const [sharingAdmin,relayAdmin,relayOnSharing,sharingOnRelay,owner,relayOwner]=await Promise.all([
    ["sharing-admin",sAud],["relay-admin",rAud],["relay-admin",sAud],["sharing-admin",rAud],["owner",sAud],["owner",rAud],
  ].map(x=>token(...x)));
  const sharing=createSharingWorker({resolveKeys:keys}),relay=createThresholdWorker({resolveKeys:keys});
  const sEnv={SHARING_DB,SHARING_ACCESS_TEAM_ORIGIN:issuer,SHARING_ACCESS_AUDIENCE:sAud,SHARING_ORIGIN:sOrigin,
    SHARING_ADMIN_SUBJECTS:"sharing-admin",ENABLE_SHARING_MANAGEMENT:"1",
    SHARING_APP_URL:"https://reader.example.invalid/records",MANAGEMENT_PEER_ORIGIN:rOrigin,
    MANAGEMENT_CROSS_LINK_SUBJECTS:"sharing-admin"};
  const readerKey=await generateKeyPair("ES256");
  const rEnv={THRESHOLD_DB,ACCESS_TEAM_ORIGIN:issuer,ACCESS_AUDIENCE:rAud,RELAY_ACCESS_ORIGIN:rOrigin,
    RELAY_APPROVER_SUBJECTS:"relay-admin",ENABLE_THRESHOLD_MANAGEMENT:"1",ENABLE_THRESHOLD_EXPERIMENT:"1",
    THRESHOLD_MANAGEMENT_KEY:"34".repeat(32),RELAY_READER_ORIGIN:sOrigin,RELAY_READER_PUBLIC_JWK:JSON.stringify(await exportJWK(readerKey.publicKey)),RELAY_ENROLLMENT_ORIGIN:sOrigin};
  function req(origin,path,subject,body,from=origin){
    return new Request(origin+path,{method:body===undefined?"GET":"POST",
      headers:{origin:from,"Accept-Language":"ja-JP","content-type":"application/json",...(subject?{"cf-access-jwt-assertion":subject}:{})},
      body:body===undefined?undefined:JSON.stringify(body)});
  }
  sEnv.RELAY_ENROLLMENT={async recipients(vault,ids,includeRevoked){return enrollmentRecipients(THRESHOLD_DB,vault,ids,includeRevoked);},async status(vault,device){return enrollmentStatus(THRESHOLD_DB,vault,device,Math.floor(Date.now()/1000));},async rename(payload){
      return renameEnrollmentDevice(THRESHOLD_DB,{origin:sOrigin,vault:(await relayManagedRow(THRESHOLD_DB))?.vault_id,...payload,now:Math.floor(Date.now()/1000)});
    },async submit(payload){
      assert.deepEqual(Object.keys(payload).sort(),["request","subject"]);
      const {subject,request}=payload;
    const vault=(await relayManagedRow(THRESHOLD_DB))?.vault_id;
    return submitEnrollment(THRESHOLD_DB,{origin:sOrigin,vault,subject,request,now:Math.floor(Date.now()/1000)});
  }};
  const s=(path,who=sharingAdmin,body={},from)=>sharing.fetch(req(sOrigin,"/api/sharing/"+path,who,body,from),sEnv);
  const r=(path,who=relayAdmin,body={})=>relay.fetch(req(rOrigin,"/api/threshold/"+path,who,body),rEnv);
  const rApp=(path,who,body)=>relay.fetch(req(sOrigin,"/api/threshold/"+path,who,body),rEnv);
  const signedApp=async (operation,subject,body,change=body)=>{
    const path="/api/threshold/"+operation;
    const token=await signApplicationRead({key:readerKey.privateKey,issuer:sOrigin,audience:rOrigin,subject,path,body});
    return relay.fetch(new Request(sOrigin+path,{method:"POST",headers:{
      origin:sOrigin,"content-type":"application/json",[readAssertionHeader]:token},body:JSON.stringify(change)}),rEnv);
  };
  const page=(kind,path,who)=>kind==="sharing"?sharing.fetch(req(sOrigin,path,who),sEnv):relay.fetch(req(rOrigin,path,who),rEnv);
  assert.equal((await page("sharing","/manage",null)).status,401);
  assert.equal((await page("sharing","/manage",relayAdmin)).status,401);
  assert.equal((await page("sharing","/manage",relayOnSharing)).status,403);
  assert.equal((await page("sharing","/manage.js",owner)).status,403);
  assert.equal((await page("sharing","/manage.css",owner)).status,403);
  const theme=await page("sharing","/manage.css",sharingAdmin);
  assert.equal(theme.status,200);
  assert.match(theme.headers.get("content-type"),/^text\/css/);
  assert.match(await theme.text(),/prefers-color-scheme/);
  assert.equal((await page("relay","/manage",sharingOnRelay)).status,403);
  const relayPage=await page("relay","/manage",relayAdmin);
  assert.equal(relayPage.status,200);
  const relayHtml=await relayPage.text();
  assert.match(relayHtml,/<title>Passkey Vault｜端末の登録承認<\/title>/);
  assert.match(relayHtml,/<p class="eyebrow">Passkey Vault<\/p><h1>端末の登録承認<\/h1>/);
  assert.match(relayHtml,/サービスの初期設定ファイルを読み込む/);
  const sharingHtml=await(await page("sharing","/manage",sharingAdmin)).text();
  assert.ok(sharingHtml.includes(rOrigin+"/manage"));
  assert.match(sharingHtml,/<title>Passkey Vault｜保管庫の設定・復旧<\/title>/);
  assert.match(sharingHtml,/<p class="eyebrow">Passkey Vault<\/p><h1>保管庫の設定・復旧<\/h1>/);
  assert.match(sharingHtml,/>登録申請を確認<\/a>/);
  assert.doesNotMatch(sharingHtml,/>Relayの管理者設定</);
  assert.match(relayHtml,/登録の承認だけでは、データは読めません。/);
  const script=await page("sharing","/manage.js",sharingAdmin);
  assert.equal(script.status,200);
  const source=await script.text();
  assert.match(source,/この画面で指定されたファイルを選んでください/);
  assert.doesNotThrow(()=>new Function(source));
  assert.equal((await s("manage/begin",sharingAdmin,{},"https://different.example")).status,403);
  assert.equal((await s("manage/begin",relayOnSharing,{})).status,403);
  assert.equal((await s("session",owner)).status,409);
  const begun=await s("manage/begin",sharingAdmin,{ownerSubject:"owner"});
  assert.equal(begun.status,201);
  const {vaultId,ownerDevice}=await begun.json();
  assert.equal((await s("manage/begin",sharingAdmin,{})).status,409);
  const ordinary=await(await s("session",owner)).json();
  const adminSession=await(await s("session",sharingAdmin)).json();
  assert.equal(ordinary.canManage,false);
  assert.equal(ordinary.appUrl,"https://reader.example.invalid/records");
  assert.equal(adminSession.canManage,true);
  assert.equal((await page("relay","/manage",sharingOnRelay)).status,403);
  const kit=await createThresholdOwnerSetup(vaultId),{reference}=kit,epoch=1;
  const initial=await createThresholdDeviceProof(),initialReceiver=await createThresholdDeviceProof();
  const exportData={reference,ownerSubject:"owner",ownerDevice,ownerProof:initial.proofKey};
  assert.equal((await s("manage/activate",sharingAdmin,{...exportData,recoveryKey:kit.recoveryKey})).status,400);
  assert.equal((await s("manage/activate",relayOnSharing,exportData)).status,403);
  assert.equal((await r("manage/install",sharingOnRelay,kit.relaySetup)).status,403);
  assert.equal((await rApp("manage/install",sharingAdmin,kit.relaySetup)).status,403);
  assert.equal((await rApp("devices/approve",sharingAdmin,{})).status,403);
  assert.equal((await r("manage/install",relayAdmin,kit.backup)).status,400);
  assert.equal((await r("manage/install",relayAdmin,{...kit.relaySetup,recoveryKey:kit.recoveryKey})).status,400);
  assert.equal((await r("manage/install",relayAdmin,kit.relaySetup)).status,201);
  assert.equal((await r("manage/install",relayAdmin,kit.relaySetup)).status,409);
  const hidden=(await r("manage/status",relayAdmin)).headers.get("cache-control");
  assert.equal(hidden,"no-store");
  const state=JSON.stringify(await (await r("manage/status",relayAdmin)).json());
  assert.ok(!state.includes(kit.relaySetup.relaySecret));
  const encrypted=relaySql.prepare("SELECT sealed_share,iv FROM threshold_management").get();
  assert.equal(encrypted.sealed_share.length,96);
  assert.ok(!JSON.stringify(encrypted).includes(kit.relaySetup.relaySecret));
  assert.equal((await s("manage/activate",sharingAdmin,exportData)).status,200);
  assert.equal((await s("manage/activate",sharingAdmin,exportData)).status,409);
  const sRow=JSON.stringify(sharingSql.prepare("SELECT * FROM sharing_management").get());
  assert.ok(!sRow.includes(kit.recoveryKey)&&!sRow.includes(kit.relaySetup.relaySecret));

  const sign=(proof,deviceId,action,data=[])=>signThresholdSharingRequest(proof.privateKey,
    {origin:sOrigin,subject:"owner",vaultId,deviceId,epoch,action,data});
  const enroll=(proof,receiver,deviceId)=>({vaultId,deviceId,subject:"owner",proofKey:proof.proofKey,deliveryKey:receiver.proofKey});
  assert.equal((await s("register",owner,await sign(initial,ownerDevice,"register",[initial.proofKey,initialReceiver.proofKey]))).status,200);
  assert.equal((await r("devices/approve",relayAdmin,enroll(initial,initialReceiver,ownerDevice))).status,409);
  const initialRequest=await sign(initial,ownerDevice,"relay-enroll",[initial.proofKey,initialReceiver.proofKey,"E042-管理用"]);
  assert.equal((await s("relay-enroll",owner,await sign(initial,ownerDevice,"relay-enroll",
    [initial.proofKey,initialReceiver.proofKey,"private@example.invalid"]))).status,400);
  assert.equal((await s("relay-enroll",owner,{...initialRequest,data:[...initialRequest.data.slice(0,2),"別の名前"]})).status,403);
  assert.equal((await s("relay-enroll",relayOnSharing,initialRequest)).status,403);
  assert.equal((await r("relay-enroll",relayOwner,initialRequest)).status,404);
  assert.equal((await s("relay-enroll",owner,{...initialRequest,data:[initialReceiver.proofKey,initialReceiver.proofKey]})).status,403);
  assert.equal((await s("relay-enroll",owner,initialRequest)).status,201);
  assert.equal((await s("relay-enroll",owner,initialRequest)).status,409);
  const listed=await(await r("manage/status",relayAdmin)).json();
  assert.equal(listed.pending[0].displayName,"E042-管理用");
  assert.equal(listed.pending[0].email,undefined);
  assert.equal(listed.pending[0].deviceId,ownerDevice);
  assert.match(listed.pending[0].code,/^[0-9A-F]{4}(?:-[0-9A-F]{4}){2}$/);
  assert.equal((await r("manage/status",relayOwner)).status,403);
  assert.equal((await (await s("relay-status",owner,await sign(initial,ownerDevice,"relay-status"))).json()).state,"pending");
  assert.equal((await s("relay-status",sharingAdmin,await sign(initial,ownerDevice,"relay-status"))).status,403);
  const confirm={requestId:listed.pending[0].id,code:listed.pending[0].code};
  assert.equal((await r("manage/approve-enrollment",sharingOnRelay,confirm)).status,403);
  assert.equal((await r("manage/approve-enrollment",relayAdmin,{...confirm,code:"0000-0000-0000"})).status,409);
  assert.equal(relaySql.prepare("SELECT COUNT(*) AS n FROM threshold_device").get().n,0);
  assert.equal((await r("manage/approve-enrollment",relayAdmin,confirm)).status,200);
  assert.equal((await r("manage/approve-enrollment",relayAdmin,confirm)).status,409);
  assert.equal((await s("relay-enroll",owner,initialRequest)).status,409);
  assert.equal((await (await s("relay-status",owner,await sign(initial,ownerDevice,"relay-status"))).json()).state,"approved");
  const approved=(await (await r("manage/status")).json()).devices.find(d=>d.device_id===ownerDevice);
  assert.equal(approved.code,confirm.code);
  assert.equal(approved.displayName,listed.pending[0].displayName);
  assert.equal(approved.email,undefined);
  const rename=await sign(initial,ownerDevice,"relay-name",["  E042-管理端末  "]);
  assert.equal((await s("relay-name",sharingAdmin,rename)).status,403);
  assert.equal((await s("relay-name",owner,{...rename,data:["別の名前"]})).status,403);
  assert.equal((await (await s("relay-name",owner,rename)).json()).displayName,"E042-管理端末");
  assert.equal((await (await s("relay-status",owner,await sign(initial,ownerDevice,"relay-status"))).json()).displayName,"E042-管理端末");
  const recordId="synthetic-record", record=await sealThresholdRecord(reference.publicKey,recordId,"架空ログ");
  assert.equal(await registerThresholdRecord(THRESHOLD_DB,{vaultId,recordId,enc:record.enc},(await relayManagedRow(THRESHOLD_DB)).vault_id),true);
  const read=(proof,deviceId)=>signThresholdRequest(proof.privateKey,{vaultId,deviceId,subject:"owner",
    recordId,enc:record.enc,epoch,now:Math.floor(Date.now()/1000)});
  let browserShare;
  const restore=async()=>{
    const p=await prepareThresholdOwnerInstall(reference,kit.backup,kit.recoveryKey,bytes=>{ browserShare?.fill(0);browserShare=Buffer.from(bytes); });
    await p.install();
  };
  t.after(()=>browserShare?.fill(0));
  await restore();
  const open=async (proof,device)=>{
    const res=await r("contribute",relayOwner,await read(proof,device));
    assert.equal(res.status,200);
    return openThresholdRecord(reference.publicKey,recordId,record,browserShare.toString("hex"),(await res.json()).contribution);
  };
  assert.equal(await open(initial,ownerDevice),"架空ログ");
  assert.equal((await rApp("session",relayAdmin,{})).status,401);
  assert.equal((await rApp("session",sharingAdmin,{})).status,401);
  assert.equal((await (await signedApp("session","owner",{})).json()).canApprove,false);
  assert.equal((await signedApp("session","owner",{},{modified:1})).status,401);
  const viaApp=await signedApp("contribute","owner",await read(initial,ownerDevice));
  assert.equal(viaApp.status,200);
  assert.equal(await openThresholdRecord(reference.publicKey,recordId,record,browserShare.toString("hex"),
    (await viaApp.json()).contribution),"架空ログ");
  assert.equal((await s("manage/reserve",sharingAdmin)).status,409);
  assert.equal((await r("devices/revoke",relayAdmin,{vaultId,deviceId:ownerDevice})).status,200);
  assert.equal((await s("manage/revoke",sharingAdmin,{deviceId:ownerDevice})).status,200);
  assert.equal((await r("contribute",relayOwner,await read(initial,ownerDevice))).status,403);
  assert.equal((await s("manage/reserve",relayOnSharing)).status,403);
  const recovery=await s("manage/reserve",sharingAdmin);
  assert.equal(recovery.status,201);
  const {recoveryDevice}=await recovery.json();
  const rep=await createThresholdDeviceProof(),receiver=await createThresholdDeviceProof();
  const promotion={vaultId,epoch,publicKey:reference.publicKey,ownerSubject:"owner",ownerDevice:recoveryDevice,ownerProof:rep.proofKey};
  assert.equal((await s("manage/promote",sharingAdmin,promotion)).status,409);
  assert.equal((await s("manage/promote",sharingAdmin)).status,409);
  assert.equal((await s("register",owner,await sign(rep,recoveryDevice,"register",[rep.proofKey,receiver.proofKey]))).status,200);
  assert.equal((await s("targets",owner,await sign(rep,recoveryDevice,"targets"))).status,403);
  assert.equal((await s("manage/promote",relayOnSharing,promotion)).status,403);
  const ready=await sign(rep,recoveryDevice,"recovery-ready");
  assert.equal((await s("recovery-ready",relayOnSharing,ready)).status,403);
  await restore();
  assert.equal((await s("recovery-ready",owner,ready)).status,200);
  assert.equal((await s("recovery-ready",owner,ready)).status,200,"notification can be retried");
  const readyStatus=await(await s("manage/status",sharingAdmin)).json();
  assert.equal(readyStatus.recoveryReady,true);
  assert.equal(readyStatus.ownerDevice,ownerDevice);
  assert.equal((await s("manage/promote",relayOnSharing)).status,403);
  assert.equal((await s("manage/promote",sharingAdmin)).status,200);
  assert.equal((await s("relay-enroll",owner,await sign(rep,recoveryDevice,"relay-enroll",[rep.proofKey,receiver.proofKey]))).status,201);
  assert.equal((await r("contribute",relayOwner,await read(rep,recoveryDevice))).status,403);
  const [recoveredRequest]=(await(await r("manage/status",relayAdmin)).json()).pending;
  assert.equal((await r("manage/approve-enrollment",relayAdmin,{requestId:recoveredRequest.id,code:recoveredRequest.code})).status,200);
  assert.equal((await s("targets",owner,await sign(rep,recoveryDevice,"targets"))).status,200);
  assert.equal(await open(rep,recoveryDevice),"架空ログ");
  assert.equal((await r("contribute",relayOwner,await read(initial,ownerDevice))).status,403);
});

test("Worker bundling leaves the browser management script self-contained", async () => {
  const output=await build({ entryPoints:["src/management-page.mjs"],bundle:true,write:false,format:"esm",keepNames:true });
  const url="data:text/javascript;base64,"+Buffer.from(output.outputFiles[0].text).toString("base64");
  const { managementAsset }=await import(url);
  const source=await managementAsset("/manage.js","sharing").text();
  assert.doesNotMatch(source,/__name/);
  const elements=new Map();
  const doc={
    querySelector:()=>({dataset:{role:"sharing"}}),
    getElementById(id){
      if(!elements.has(id))elements.set(id,{value:"",replaceChildren(){}});
      return elements.get(id);
    },
  };
  let called=0;
  new Function("document","addEventListener","fetch",source)(doc,()=>{},async()=>{
    called++;
    return Response.json({phase:"new",devices:[]});
  });
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(called,1);
  assert.equal(elements.get("summary").textContent,"Not set up");
  assert.equal(elements.get("notice").textContent,"");
  assert.equal(elements.get("begin-section").hidden,false);
});


test("Relay never reapplies a signed enrollment, bounds the queue and cannot approve an expired or rejected request",async t=>{
  const [sql,db]=await database(t,"threshold",["0001_threshold.sql","0003_enrollment_requests.sql","0004_device_enrollment_identity.sql","0005_device_display_name.sql"]);
  const origin="https://sharing.example.invalid",vault="vault",now=10000,subject="reader";
  const device=await createThresholdDeviceProof(),receiver=await createThresholdDeviceProof();
  const bind=(n,time=now,from=origin,who=subject)=>signThresholdSharingRequest(device.privateKey,
    {origin:from,subject:who,action:"relay-enroll",vaultId:vault,deviceId:"device-"+n,epoch:1,
      data:[device.proofKey,receiver.proofKey],now:time});
  const send=(request,time=now,who=subject)=>submitEnrollment(db,{origin,vault,subject:who,request,now:time});
  assert.equal((await send(await bind(0,now,"https://unknown.example"))).status,403);
  assert.equal((await send(await bind(0,now,origin,"other"))).status,403);
  assert.equal((await send(await bind(0,now-31))).status,403);
  for(let i=0;i<5;i++)assert.equal((await send(await bind(i))).status,201);
  assert.equal((await send(await bind(6))).status,429);
  const pending=await pendingEnrollments(db,vault,now);
  assert.equal(pending.length,5);
  const item=pending[0];
  assert.equal(await decideEnrollment(db,"reject-enrollment",vault,item.id,now),true);
  assert.equal(await decideEnrollment(db,"approve-enrollment",vault,item.id,now,item.code),false);
  assert.equal((await pendingEnrollments(db,vault,now)).length,4);
  const late=pending.at(-1);
  assert.equal(await decideEnrollment(db,"approve-enrollment",vault,late.id,now+86400,late.code),false);
  assert.equal((await pendingEnrollments(db,vault,now+86400)).length,0);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM threshold_enrollment_request").get().n,0);
});

test("the display-name migration removes enrollment email without invalidating existing devices or requests", async t=>{
  const [sql]=await database(t,"threshold",["0001_threshold.sql","0003_enrollment_requests.sql","0004_device_enrollment_identity.sql"]);
  sql.exec(`INSERT INTO threshold_device(vault_id,device_id,subject,proof_key,delivery_key,enrollment_email)
    VALUES('test','old','person','proof','receiver','old@example.invalid');
    INSERT INTO threshold_enrollment_request(id,vault_id,epoch,device_id,subject,email,proof_key,delivery_key,nonce,created_at,expires_at)
    VALUES('request','test',1,'new','person','pending@example.invalid','new-proof','new-receiver','nonce',1,9999)`);
  sql.exec(await readFile(new URL("../migrations-threshold/0005_device_display_name.sql",import.meta.url),"utf8"));
  assert.equal(sql.prepare("SELECT proof_key FROM threshold_device").get().proof_key,"proof");
  assert.equal(sql.prepare("SELECT nonce FROM threshold_enrollment_request").get().nonce,"nonce");
  assert.equal(sql.prepare("SELECT display_name FROM threshold_device").get().display_name,null);
  assert.throws(()=>sql.prepare("SELECT email FROM threshold_enrollment_request"));
  assert.throws(()=>sql.prepare("SELECT enrollment_email FROM threshold_device"));
});
