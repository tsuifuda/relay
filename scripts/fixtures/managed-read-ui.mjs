import { uiText } from "../../src/ui-locales.mjs";
import {createThresholdBrowserStore,createThresholdBrowserClient} from "../../packages/passkey-vault-sdk/src/threshold-browser.mjs";
import {createThresholdSharingClient} from "../../packages/passkey-vault-sdk/src/threshold-sharing-client.mjs";
const t=(source,values)=>uiText(document.documentElement.lang,source,values);
class UiError extends Error {}
const devices=createThresholdBrowserStore(), share=createThresholdSharingClient({devices}), client=createThresholdBrowserClient({devices});
const el=id=>document.getElementById(id), status=el("verifyLogStatus");
let open, rows;
const seed=el("verifyLogSeed");
void read("/__verify/records").then(r=>{seed.hidden=r.canSeed!==true;},()=>{});
async function read(path){
 const r=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
 if(!r.ok)throw Object.assign(new UiError(t("操作できませんでした（HTTP {status}）。",{status:r.status})),{status:r.status});
 return r.json();
}
seed.onclick=async()=>{
 try{await read("/__verify/seed");status.textContent=t("架空ログを保存しました。");}catch(e){status.textContent=e instanceof UiError?e.message:t("操作を完了できませんでした");}
};
el("verifyLogCheck").onclick=async()=>{
 const b=el("verifyLogOpen");b.disabled=true;open=undefined;
 try{
  const session=await read("/api/sharing/session");
  rows=await read("/__verify/records");
  const deviceId=session.ownerDevice||localStorage.getItem("pv-device:"+session.vaultId+":"+session.subject);
  if(!rows.records.length)throw new UiError(t("先に架空ログを保存してください。"));
  if(!deviceId)throw new UiError(t("先に端末を登録してください。"));
  open=await client.prepareSharedOpen({vaultId:session.vaultId,deviceId},share);
  b.disabled=false;status.textContent=t("架空ログを開けます。");
 }catch(e){status.textContent=e.status===403?t("この端末はまだ閲覧できません。端末管理で閲覧の許可と設定を確認してください。"):e instanceof UiError?e.message:t("操作を完了できませんでした");}
};
el("verifyLogOpen").onclick=async()=>{
 if(!open)return;
 const f=open;open=undefined;el("verifyLogOpen").disabled=true;
 let s;
 try{
  s=await f();const out=[];
  for(const {id,row} of rows.records)out.push(await s.open(rows.publicKey,id,row));
  status.textContent=t("復号成功：")+out.join(" / ");
 }catch(e){status.textContent=e instanceof UiError?e.message:t("操作を完了できませんでした");}finally{s?.close();}
};
