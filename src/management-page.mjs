import { englishUi, localizeMarkup } from "./ui-locales.mjs";
import { uiTheme } from "./ui-theme.mjs";
const errors={enrollment_unavailable:"申請が期限切れか、すでに処理されています。先に状態を更新してください。",recovery_not_reported:"復旧先端末からの申請をまだ受け取っていません。",storage_key_missing:"初回のホスティング設定が必要です。",already_started:"初期設定は開始済みです。",already_active:"この保管庫は設定済みです。",
 already_configured:"端末の登録承認は設定済みです。上書きできません。",invalid_configuration:"サービスの初期設定ファイルが正しくありません。",
 configuration_mismatch:"保管庫、鍵のバージョン、または所有者の端末が一致しません。",revoke_owner_first:"まず紛失した所有端末のアクセスを停止してください。",
 unknown_recovery_device:"復旧先端末が登録されていません。",device_unavailable:"その端末はアクセス停止済みか未登録です。",not_ready:"今の状態ではこの操作はできません。"};
const page=(title,role,peer)=>'<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><link rel="stylesheet" href="/manage.css"><main data-role="'+role+'"><header class="hero"><p class="eyebrow">'+title.slice(0,title.indexOf('｜'))+'</p><h1>'+title.slice(title.indexOf('｜')+1)+'</h1><p>'+
(role==="sharing"?"保管庫の初期設定と、登録済みの端末を失ったときの復旧を行います。日常のデータ共有は「この端末とデータの共有」で行います。":"新しい端末の登録を承認し、使わなくなった端末のアクセスを停止します。登録の承認だけでは、データは読めません。")+'</p></header>'+
'<output id="notice" role="status">設定を確認中</output><p class="status" id="summary" role="status" hidden></p>'+
'<nav class="operation-nav" aria-label="操作メニュー"><button id="reload">状態を更新</button>'+
(role==="sharing"?'<a id="devices-link" href="/devices" class="button-link" hidden>この端末とデータの共有を開く</a>':"")+
(peer?'<a class="button-link" href="'+peer+'">'+(role==="sharing"?"登録申請を確認":"復旧の設定を開く")+'</a>':"")+'</nav>'+
'<p id="revoke-followup" class="inset" hidden>この端末からの閲覧と共有を止めるには、もう一方の画面でもアクセスを停止してください。'+
(peer?' <a href="'+peer+'#devices-section">'+(role==="sharing"?"端末の登録承認でアクセスを停止":"保管庫の設定・復旧でアクセスを停止")+'</a>':role==="sharing"?" 端末の登録承認を担当する管理者に依頼してください。":"保管庫を管理する人に依頼してください。")+'</p>'+
'<section id="begin-section" hidden><h2>保管庫を作る</h2><p>所有者本人が始める場合は空欄のまま進んでください。他の人が所有者の場合は、その人の認証サービスの利用者IDを指定します。</p><label>所有者の利用者ID（任意）<input id="owner-subject" autocomplete="off"></label> <button class="primary" id="begin">初期設定を開始</button></section>'+
'<section id="activate-section" hidden><h2>保管庫の設定ファイルを読み込む</h2><p>本人確認済みの所有者から受け取った保管庫の設定ファイルを選んでください。</p><label>保管庫の設定ファイル <input type="file" id="activate-file" accept=".json,application/json"></label> <button class="primary" id="activate">設定ファイルを読み込む</button></section>'+
 '<section id="storage-section" hidden><h2>はじめに一度だけ鍵を設定する</h2><p>導入担当者が、ここで生成した値をCloudflare Workerのシークレット <code>THRESHOLD_MANAGEMENT_KEY</code> に登録します。初期設定後に変更すると端末の登録承認に使う保管データを読み込めなくなります。復旧コードとは別です。</p><button class="primary" id="generate-key">設定用の鍵を生成してコピー</button> <input id="storage-key" hidden readonly autocomplete="off" aria-label="設定用の鍵"></section>'+
'<section id="install-section" hidden><h2>端末の登録承認を有効にする</h2><p>保管庫を作ったときに保存した「サービスの初期設定ファイル」を選んでください。読み込むのは最初の一度だけです。</p><label>サービスの初期設定ファイル <input type="file" id="install-file" accept=".json,application/json"></label> <button class="primary" id="install">サービスの初期設定ファイルを読み込む</button></section>'+
'<section id="approve-section" hidden><h2>端末登録を承認</h2><p>登録する人と端末を確認し、その端末から受け取った確認ファイルを選んでください。承認しただけでは、既存のデータは読めません。</p><label>この端末の確認ファイル <input type="file" id="approve-file" accept=".json,application/json"></label> <button class="primary" id="approve">端末登録を承認</button></section>'+
 '<section id="enrollment-section" hidden><h2>承認待ちの申請</h2><p>表示名は目印です。手元の端末、または本人に確認した端末の照合コードと一致する場合に承認してください。この承認だけでは既存のデータを読めません。</p><p id="no-enrollments">承認待ちの端末はありません。</p><ul class="device-list" id="enrollment-list"></ul></section>'+
'<section id="reserve-section" hidden><h2>端末をすべて失ったときの復旧</h2><p>失くした端末のアクセスは「端末の登録承認」と、この画面の両方で停止します。復旧コードは管理者に渡しません。</p><button class="primary" id="reserve">新しい端末での復旧を許可</button></section>'+
'<section id="promote-section" hidden><h2>復旧先へ切り替える</h2><p>所有者に<a href="/devices?recover=1">端末の復旧画面</a>を案内し、端末での復旧後、ここに申請が表示されます。本人と端末を確認してから承認してください。</p><p id="recovery-request"></p><button class="primary" id="promote">この復旧先を承認</button></section>'+
'<section id="devices-section" hidden><h2>端末一覧</h2><ul class="device-list" id="device-list"></ul></section>'+
'<details id="vault-details" class="technical-details" hidden><summary>詳細情報</summary><dl class="identifier-list"><div><dt>保管庫ID</dt><dd><code id="vault-id"></code><button type="button" id="copy-vault-id">コピー</button></dd></div><div><dt>鍵のバージョン</dt><dd id="vault-epoch"></dd></div></dl><p id="vault-copy-status" role="status"></p></details>'+
'</main><script defer src="/manage.js"></script></html>';
// Keep browser code out of the Worker bundler. It executes in a different realm.
const browserAdmin = String.raw`(function browserAdmin(messages,english){
  const language=document.documentElement?.lang??"en";
  const t=(source,values={})=>(language==="ja"?source:english[source]??source)
    .replace(/\{(\w+)\}/g,(placeholder,key)=>Object.hasOwn(values,key)?String(values[key]):placeholder);
  class UiError extends Error {}
  const el=id=>document.getElementById(id),sharing=document.querySelector("main").dataset.role==="sharing";
  const base=sharing?"/api/sharing/manage/":"/api/threshold/manage/";
  let busy=false,info,noticeTimer,didFollowLink=false;
  async function request(action,payload={}){
    const endpoint=!sharing&&["approve","revoke"].includes(action)?"/api/threshold/devices/"+action:base+action;
    const out=await fetch(endpoint,{method:"POST",redirect:"error",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
    const body=await out.json();
    if(!out.ok)throw new UiError(messages[body.error]?t(messages[body.error]):t("操作できませんでした（HTTP {status}）。",{status:out.status}));
    return body;
  }
  const show=(id,on)=>{el(id+"-section").hidden=!on;};
  const node=(tag,className,content)=>{
    const item=document.createElement(tag);
    if(className)item.className=className;
    if(content)item.textContent=content;
    return item;
  };
  async function copy(value,notice){
    try{await navigator.clipboard.writeText(value.textContent);notice.textContent=t("IDをコピーしました。");}
    catch{
      const range=document.createRange();range.selectNodeContents(value);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      notice.textContent=t("選択したIDを手動でコピーしてください。");
    }
  }
  function deviceCard(li,{name,code,deviceId,expiresAt}){
    const card=node("div","device-card");
    card.append(node("strong","device-name",name||t("登録端末")));
    if(code)card.append(node("p","", t("照合コード: ")+code));
    if(expiresAt)card.append(node("p","muted",t("申請期限: ")+new Date(expiresAt*1000).toLocaleString(language==="ja"?"ja-JP":"en")));
    const details=node("details","technical-details"), id=node("code",null,deviceId);
    const copyButton=node("button",null,t("コピー")), copyStatus=node("p","", "");
    copyStatus.setAttribute("role","status");
    copyButton.setAttribute("aria-label",t("端末IDをコピー"));
    copyButton.onclick=()=>copy(id,copyStatus);
    details.append(node("summary",null,t("端末ID")),id,copyButton,copyStatus);
    card.append(details);
    li.append(card);
  }
  el("copy-vault-id").onclick=()=>copy(el("vault-id"),el("vault-copy-status"));
  async function refresh(){
    info=await request("status");
    const labels={new:t("未設定"),setup:t("初期設定中"),active:t("運用中"),recovery:t("新しい端末で復旧中")};
    el("summary").hidden=false;
    el("summary").textContent=labels[info.phase]??t("状態を確認できません");
    el("vault-details").hidden=!info.vaultId;
    el("vault-id").textContent=info.vaultId??"";
    el("vault-epoch").textContent=info.epoch??"";
    show("begin",sharing&&info.phase==="new");show("activate",sharing&&info.phase==="setup");
    show("storage",!sharing&&info.phase==="new"&&!info.storageReady);
    show("install",!sharing&&info.phase==="new"&&info.storageReady);
    if(info.storageReady){el("storage-key").value="";el("storage-key").hidden=true;}show("approve",!sharing&&info.phase==="active"&&!info.enrollmentEnabled);
    show("enrollment",!sharing&&info.phase==="active"&&info.enrollmentEnabled);
    const queue=info.pending??[];
    el("no-enrollments").hidden=queue.length>0;
    el("enrollment-list").replaceChildren(...queue.map(row=>{
      const li=node("li");
      deviceCard(li,{name:row.displayName,code:row.code,deviceId:row.deviceId,expiresAt:row.expiresAt});
      for(const [action,caption] of [["approve-enrollment",t("端末登録を承認")],["reject-enrollment",t("却下")]]){
        const b=document.createElement("button");
        b.className=action==="approve-enrollment"?"primary":"danger";
        b.textContent=caption;
        b.onclick=()=>run(async()=>{
          if(!confirm(t(action==="approve-enrollment"?"端末登録を承認しますか？":"この申請を却下しますか？")+"\n"+t("端末の表示名: ")+(row.displayName??t("なし"))+"\n"+t("照合コード: ")+row.code))return "";
          await request(action,action==="approve-enrollment"?{requestId:row.id,code:row.code}:{requestId:row.id});
          await refresh();
          return action==="approve-enrollment"?t("端末登録を承認しました。データの閲覧許可は別です。"):t("端末登録の申請を却下しました。");
        },b);
        li.append(b);
      }
      return li;
    }));
    const devicesVisible=!!info.vaultId&&(info.phase==="active"||info.phase==="recovery");
    show("devices",devicesVisible);
    if(devicesVisible&&!didFollowLink&&typeof location!=="undefined"&&location.hash==="#devices-section"){
      didFollowLink=true;
      el("devices-section").scrollIntoView({block:"start"});
    }
    show("reserve",sharing&&info.phase==="active");show("promote",sharing&&info.phase==="recovery");
    el("recovery-request").textContent=info.recoveryReady
      ?t("復旧先の申請が届きました。本人: {owner} / 端末: {device}",{owner:info.ownerSubject,device:info.recoveryDevice})
      :t("新しい端末からの申請を待っています。「状態を更新」で確認できます。");
    el("promote").disabled=!info.recoveryReady;
    if(sharing)el("devices-link").hidden=info.phase==="new";
    el("device-list").replaceChildren(...(info.devices??[]).map(row=>{
      const li=document.createElement("li"),b=document.createElement("button");
      deviceCard(li,{name:row.displayName,code:row.code,deviceId:row.device_id});
      if(row.revoked_at!==null){
        const badge=document.createElement("span");badge.className="badge";badge.textContent=t("アクセス停止済み");li.append(badge);return li;
      }
      b.className="danger";
      b.textContent=t("この端末のアクセスを停止");
      b.onclick=()=>run(async()=>{
        if(!confirm(t("この画面で端末のアクセスを停止しますか？")+"\n"+(row.displayName?row.displayName+"\n":"")+(row.code?t("照合コード: ")+row.code:t("端末ID: ")+row.device_id)))return "";
        await request("revoke",sharing?{deviceId:row.device_id}:{vaultId:info.vaultId,deviceId:row.device_id});
        await refresh();el("revoke-followup").hidden=false;return t("この画面で端末のアクセスを停止しました。");
      },b);
      li.append(b);return li;
    }));
  }
  async function run(operation,trigger){
    if(busy)return;
    busy=true;
    clearTimeout(noticeTimer);
    const notice=el("notice"), section=trigger?.closest("section");
    if(section)section.append(notice);
    if(trigger)trigger.disabled=true;
    if(notice.dataset)notice.dataset.state="pending";
    notice.textContent=t("処理中…");
    try{
      notice.textContent=(await operation())||"";
      if(notice.dataset)notice.dataset.state="success";
      if(notice.textContent)noticeTimer=setTimeout(()=>{notice.textContent="";},6500);
    }catch(e){
      notice.textContent=e instanceof UiError?e.message:t("操作を完了できませんでした");
      if(notice.dataset)notice.dataset.state="error";
    }finally{
      if(section?.hidden)el("summary").after(notice);
      if(trigger)trigger.disabled=false;
      busy=false;
    }
  }
  const allowedFiles={
    install:["vaultId","epoch","publicKey","relaySecret"],
    activate:["reference","ownerSubject","ownerDevice","ownerProof"],
    approve:["vaultId","deviceId","subject","proofKey","deliveryKey"],
    promote:["vaultId","epoch","publicKey","ownerSubject","ownerDevice","ownerProof"],
  };
  const exact=(p,names)=>p&&!Array.isArray(p)&&typeof p==="object"&&Object.keys(p).length===names.length&&
    names.every(x=>Object.hasOwn(p,x));
  for(const id of ["activate","install","approve"])el(id).onclick=()=>run(async()=>{
    const input=el(id+"-file"),file=input.files[0];
    if(!file||file.size>4096)throw new UiError(t("対応する設定ファイルを選んでください。"));
    let p;try{p=JSON.parse(await file.text());}catch{throw new UiError(t("JSONファイルを読み込めませんでした。"));}
    if(!exact(p,allowedFiles[id]) || (id==="activate" &&
      !exact(p.reference,["vaultId","epoch","publicKey","publicShare","relayPublic"]))) {
      throw new UiError(t("この画面で指定されたファイルを選んでください。バックアップファイルや復旧コードは送信しません。"));
    }
    await request(id,p);input.value="";await refresh();return t("反映しました。");
  },el(id));
  el("generate-key").onclick=()=>run(async()=>{
    if(sharing||info.phase!=="new"||info.storageReady)return "";
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    const input=el("storage-key");
    if (!input.value) input.value=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
    bytes.fill(0);
    try{await navigator.clipboard.writeText(input.value);return t("設定用の鍵をコピーしました。");}
    catch{input.hidden=false;input.select();return t("設定用の鍵を手動でコピーしてください。");}
  },el("generate-key"));
  addEventListener("pagehide",()=>{el("storage-key").value="";});
  el("begin").onclick=()=>run(async()=>{
    const ownerSubject=el("owner-subject").value.trim();
    await request("begin",ownerSubject?{ownerSubject}:{});
    await refresh();return t("「この端末とデータの共有」で、所有者が初期設定を続けてください。");
  },el("begin"));
  el("reserve").onclick=()=>run(async()=>{
    if(!confirm(t("本人を確認し、失った端末を「端末の登録承認」と、この画面の両方でアクセスを停止しましたか？")))return "";
    await request("reserve");await refresh();return t("復旧先の端末で復旧画面を開いてください。");
  },el("reserve"));
  el("promote").onclick=()=>run(async()=>{
    if(!info.recoveryReady||!confirm(t("この復旧先の本人と端末を確認しましたか？")))return "";
    await request("promote");await refresh();return t("反映しました。");
  },el("promote"));
  el("reload").onclick=()=>run(refresh);
  run(refresh);
})`;
// The target is administrator-configured. No caller-supplied return URL,
// credentials, or recovery information is allowed in this navigation.
export function managementPeerLink(env,role,actor) {
  const allow=env.MANAGEMENT_CROSS_LINK_SUBJECTS?.split(",").map(value=>value.trim()) ?? [];
  if (!actor?.canApprove || !allow.includes(actor.subject) || !env.MANAGEMENT_PEER_ORIGIN) return undefined;
  try {
    const url=new URL(env.MANAGEMENT_PEER_ORIGIN);
    if (url.protocol!=="https:" || url.origin!==env.MANAGEMENT_PEER_ORIGIN ||
      url.origin===(role==="sharing"?env.SHARING_ORIGIN:env.RELAY_ACCESS_ORIGIN)) return undefined;
    return url.origin+"/manage";
  } catch{return undefined;}
}
export function managementAsset(path,role,peer,language="en"){
  const headers={"cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer",
    "content-security-policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
  if(path==="/manage.css")return new Response(uiTheme,{headers:{...headers,"content-type":"text/css; charset=utf-8"}});
  return path==="/manage.js"?new Response(browserAdmin+"("+JSON.stringify(errors)+","+JSON.stringify(englishUi)+");",
    {headers:{...headers,"content-type":"text/javascript; charset=utf-8"}})
    :new Response(localizeMarkup(page(role==="sharing"?"Passkey Vault｜保管庫の設定・復旧":"Passkey Vault｜端末の登録承認",role,peer),language),
      {headers:{...headers,"content-type":"text/html; charset=utf-8","Content-Language":language,"Vary":"Accept-Language"}});
}
