import { uiText } from "../../ui-locales.mjs";
import { createThresholdOwnerSetup } from "../../../packages/passkey-vault-sdk/src/threshold-owner-setup.mjs";
import { createThresholdBrowserStore } from "../../../packages/passkey-vault-sdk/src/threshold-browser.mjs";
import { createThresholdSharingClient, relayEnrollmentCode } from "../../../packages/passkey-vault-sdk/src/threshold-sharing-client.mjs";

const t=(source,values)=>uiText(document.documentElement.lang,source,values);
class UiError extends Error {}
const byId = name => document.getElementById(name);
const status = byId("status");
const controls = Object.fromEntries([...document.querySelectorAll("button")].map(b => [b.id, b]));
const devices = createThresholdBrowserStore();
const client = createThresholdSharingClient({ devices });
const setupUrls = [];
const publicUrls = new Map();
const recoveryMode = new URLSearchParams(location.search).get("recover") === "1";
if (recoveryMode) {
  document.title = t("Passkey Vault｜端末の復旧");
  byId("screenName").textContent = t("端末の復旧");
}
let initialKit;
let initialSaved = false;
let initialInstall, recoveryInstall, selectedBackup, backupVersion = 0;
function clearSetup() {
  for (const url of setupUrls.splice(0)) URL.revokeObjectURL(url);
  for (const id of ["saveRelay", "saveReference", "saveBackup"]) byId(id).removeAttribute("href");
  initialKit = undefined;
  initialInstall = undefined;
  byId("setupSaved").checked = false;
  controls.saveInitialShare.disabled = true;
  byId("newKey").value = "";
  byId("setupDownloads").hidden = true;
  controls.copyNewKey.disabled = true;
}
function download(id, filename, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  setupUrls.push(url);
  byId(id).href = url;
  byId(id).download = filename;
}
function publicFile(id,filename,details,payload){
  byId(details).textContent=JSON.stringify(payload,null,2);
  if(publicUrls.has(id)) URL.revokeObjectURL(publicUrls.get(id));
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
  publicUrls.set(id,url);
  const link=byId(id);link.href=url;link.download=filename;
}
let identity, device, registerFallback, pendingShare, pendingReceive, locked = false, selectionVersion=0;
const enrollmentMessages={not_requested:t("データを読むには、まずこの端末の登録を申請してください。"),
  pending:t("申請済み。管理者の承認を待っています。"),approved:t("端末登録済み。"),
  rejected:t("申請は却下されました。管理者に確認してください。"),unavailable:t("この端末の登録を確認できません。管理者に確認してください。")};
function setEnrollment(state,displayName=null){
  const name=byId("currentDeviceName"),editor=byId("deviceNameEditor"),input=byId("deviceDisplayName");
  byId("relayState").textContent=enrollmentMessages[state]??enrollmentMessages.unavailable;
  controls.sendRelayRequest.hidden=state!=="not_requested";
  controls.sendRelayRequest.disabled=controls.sendRelayRequest.hidden;
  name.hidden=!displayName;
  name.textContent=displayName?t("端末の表示名: ")+displayName:"";
  editor.hidden=state!=="not_requested"&&state!=="approved";
  editor.open=state==="not_requested";
  input.value=displayName??"";
  controls.saveDeviceName.hidden=state!=="approved";
  controls.saveDeviceName.disabled=controls.saveDeviceName.hidden;
}
async function renderTargets(targets){
  const list=byId("targetList");
  list.replaceChildren();
  byId("noTargets").hidden=targets.length!==0;
  byId("targets").hidden=targets.length===0;
  for(const target of targets){
    const code=await relayEnrollmentCode(target.proofKey);
    const card=document.createElement("label");
    card.className="inset target-card";
    const radio=document.createElement("input");
    radio.type="radio"; radio.name="sharing-target"; radio.value=target.deviceId;
    const info=document.createElement("span"), name=document.createElement("strong"), fingerprint=document.createElement("span");
    name.textContent=target.displayName??t("表示名なし");
    fingerprint.textContent=t("照合コード: ")+code;
    info.className="target-card-info";
    info.append(name,fingerprint);
    card.append(radio,info); list.append(card);
    radio.addEventListener("change",async()=>{
      invalidateShare();
      if(!radio.checked)return;
      const version=selectionVersion;
      const note=byId("targetStatus");
      note.textContent=t("共有先を確認中…");
      try{
        const permit=await client.prepareSend(device,target);
        if(version!==selectionVersion||!radio.checked)return;
        pendingShare=permit;
        note.textContent=t("共有先: {name}（{code}）。端末に表示されている照合コードと見比べてください。",{name:name.textContent,code});
        controls.send.hidden=false; controls.send.disabled=false;
      }catch{
        if(version===selectionVersion)note.textContent=t("共有先を確認できません。状態を更新してください。");
      }
    });
  }
}
function show(message) { status.textContent = message; }

function invalidateShare() {
  selectionVersion++;
  pendingShare = undefined;
  controls.send.disabled = true;
  controls.send.hidden = true;
  byId("targetStatus").textContent="";

}
function updateRecoveryButton() {
  controls.recoverOwner.disabled = !recoveryInstall || !selectedBackup ||
    !/^[a-fA-F0-9]{64}$/.test(byId("recoveryKey").value.trim());
}
function resetRecovery() {
  ++backupVersion;
  recoveryInstall = selectedBackup = undefined;
  byId("backup").value = "";
  byId("recoveryKey").value = "";
  updateRecoveryButton();
}
async function readBackupFile() {
  const version=++backupVersion, input=byId("backup");
  selectedBackup=undefined;
  updateRecoveryButton();
  const file=input.files[0], reference=identity.reference;
  if(!file)return;
  if(file.size>2048){show(t("バックアップファイルを選んでください。"));return;}
  try{
    const backup=JSON.parse(await file.text());
    if(version!==backupVersion)return;
    if(!reference || backup?.format!=="threshold-offline-device-recovery-v2" || backup.epoch!==reference.epoch || backup.publicShare!==reference.publicShare){
      show(t("この保管庫の最新のバックアップファイルを選んでください。"));
      return;
    }
    selectedBackup=backup;
    updateRecoveryButton();
  }catch{
    if(version===backupVersion)show(t("バックアップファイルを読み込めませんでした。"));
  }
}
async function loadSession() {
  const response = await fetch("/api/sharing/session", { method: "POST", credentials: "same-origin",
    redirect: "error", headers: { "content-type": "application/json" }, body: "{}" });
  if (!response.ok) throw new UiError(t("この画面にサインインしてください"));
  return response.json();
}
async function refresh() {
  const current = await loadSession();
  if (current.subject !== identity.subject || current.vaultId !== identity.vaultId) throw new UiError(t("アカウントが変わりました。開き直してください"));
  if (recoveryMode && current.recoveryDevice !== device.deviceId) throw new UiError(t("復旧先が変更されました。開き直してください。"));
  identity = current;
  byId("goToManage").hidden = !identity.canManage;
  const back = byId("backToApp");
  const app = identity.appUrl && new URL(identity.appUrl);
  back.hidden = !app || app.protocol !== "https:";
  if (!back.hidden) back.href = app.href;
  else back.removeAttribute("href");
  const entry = await devices.getDevice(device);
  controls.check.disabled = false;
  controls.register.disabled = !!entry;
  controls.register.hidden = !!entry;
  controls.receive.disabled = true;
  controls.receive.hidden = true;
  pendingReceive = undefined;
  invalidateShare();
  if (identity.setupOnly && !identity.ownerDevice) {
    controls.register.disabled = true;
    return t("保管庫の初期設定中です。");
  }
  if (!entry) return t("この端末を登録してください。");
  // Proof and receiver keys are public. Never include private keys or PRF data.
  byId("registration").hidden = !!identity.relayEnrollment;
  publicFile("saveRegistration","passkey-vault-device-registration.json","registrationDetails",{
    vaultId: entry.vaultId, deviceId: entry.deviceId, subject:identity.subject,
    proofKey: entry.proofKey, deliveryKey: entry.deliveryKey,
  });
  byId("relayRequest").hidden = true;
  controls.sendRelayRequest.disabled = true;
  controls.sendRelayRequest.hidden = true;
  if (identity.setupOnly) {
    byId("setupSection").hidden = false;
    const hasShare = await devices.deviceEpoch(device) > 0;
    controls.makeSetup.disabled = hasShare || setupUrls.length > 0;
    if (hasShare) return t("この端末の初期設定は済んでいます。管理者による有効化を待っています。");
    return t("バックアップファイルと復旧コードを作成し、別々に保管してください。");
  }
  byId("setupSection").hidden = true;
  await client.register(device);
  const localEpoch = await devices.deviceEpoch(device);
  const isOwner = identity.ownerDevice === device.deviceId;
  byId("shareSection").hidden = !isOwner;
  const isCandidate = identity.recoveryDevice === device.deviceId && recoveryMode;
  let relayState;
  if(identity.relayEnrollment && (!isCandidate || localEpoch===identity.epoch)){
    byId("relayRequestCode").textContent = await relayEnrollmentCode(entry.proofKey);
    byId("relayRequest").hidden = false;
    const status=await client.relayEnrollmentStatus(device);
    relayState=status.state;
    setEnrollment(relayState,status.displayName);
  }
  byId("recoverSection").hidden = !(isOwner || isCandidate) || localEpoch !== 0 || !identity.reference;
  byId("promotionSection").hidden = !isCandidate || localEpoch !== identity.epoch || identity.canRequestRecovery;
  if(isCandidate && localEpoch===identity.epoch && identity.canRequestRecovery) {
    try { await client.requestRecoveryApproval(device); }
    catch { return t("この端末での復旧は済んでいます。管理者への通知を再試行するには「状態を更新」を押してください。"); }
  }
  if (!byId("promotionSection").hidden) {
    publicFile("savePromotion","passkey-vault-recovered-owner.json","promotionDetails",{
      vaultId: identity.vaultId, epoch: identity.epoch, publicKey: identity.reference.publicKey,
      ownerSubject: identity.subject, ownerDevice: device.deviceId, ownerProof: entry.proofKey,
    });
  }
  if (!byId("recoverSection").hidden) {
    recoveryInstall = await devices.prepareOwnerPasskey(device, identity.reference);
    updateRecoveryButton();
  } else {
    resetRecovery();
  }
  if (isOwner && localEpoch === identity.epoch) await renderTargets(await client.listTargets(device));
  else await renderTargets([]);
  if (isCandidate) return localEpoch === identity.epoch
    ? t("この端末での復旧が済みました。管理者の確認を待っています。")
    : t("保存したバックアップファイルと復旧コードを使って、この端末を復旧してください。");
  if (!isOwner && localEpoch < identity.epoch) {
    if(relayState&&relayState!=="approved")return "";
    try { pendingReceive = await client.prepareReceive(device, identity.epoch); }
    catch (e) { if (e.status === 403) return t("端末登録済み。閲覧許可待ちです。"); throw e; }
    controls.receive.hidden = false;
    controls.receive.disabled = false;
    return t("この端末での閲覧が許可されました。");
  }
  if(relayState&&relayState!=="approved")return "";
  return localEpoch === identity.epoch ? t("この端末はデータを開く準備ができています。") : t("共有元端末を設定してください。");
}
const actions = {
  async makeSetup() {
    if (!identity.setupOnly || identity.epoch !== 1 || setupUrls.length) throw new UiError(t("新規の初期設定ではありません"));
    const metadata = await devices.getDevice(device);
    if (!metadata?.proofKey) throw new UiError(t("先にこの端末を登録してください"));
    if (await devices.deviceEpoch(device) !== 0) throw new UiError(t("この端末の初期設定は済んでいます"));
    const kit = await createThresholdOwnerSetup(device.vaultId);
    initialInstall = await devices.prepareOwnerPasskey(device, kit.reference);
    initialKit = { backup: kit.backup, recoveryKey: kit.recoveryKey };
    download("saveRelay", "passkey-vault-relay-setup.json", kit.relaySetup);
    download("saveReference", "passkey-vault-sharing-reference.json", {
      reference: kit.reference, ownerSubject: identity.subject, ownerDevice: device.deviceId, ownerProof: metadata.proofKey,
    });
    download("saveBackup", "passkey-vault-encrypted-backup.json", kit.backup);
    byId("newKey").value = kit.recoveryKey;
    byId("setupDownloads").hidden = false;
    controls.copyNewKey.disabled = false;
    controls.makeSetup.disabled = true;
    return t("ファイルを保存し、バックアップファイルと復旧コードを別々に保管したことを確認してください。");
  },
  async saveInitialShare() {
    if (!initialKit || initialSaved || !byId("setupSaved").checked) throw new UiError(t("バックアップファイルと復旧コードを別々に保存してください"));
    await initialInstall(initialKit.backup, initialKit.recoveryKey);
    initialSaved = true;
    clearSetup();
    await refresh();
    return t("この端末の初期設定が完了しました。");
  },
  async copyNewKey() {
    const input = byId("newKey");
    try { await navigator.clipboard.writeText(input.value); return t("復旧コードをコピーしました。"); }
    catch { input.select(); return t("復旧コードを手動でコピーしてください。"); }
  },
  async register() {
    if (registerFallback) {
      await registerFallback();
      registerFallback = undefined;
    } else {
      const result = await devices.beginRegistration({ ...device, label: "Passkey Vault " + device.deviceId.slice(0, 64) });
      if (result.state === "needs-verification") {
        registerFallback = result.finish;
        controls.register.textContent = t("パスキーで登録を完了");
        return t("パスキーを作成しました。もう一度認証して登録を完了してください。");
      }
    }
    return refresh();
  },
  check: refresh,
  async send() {
    const permit = pendingShare;
    invalidateShare();
    if(!permit)throw new UiError(t("共有先を選び直してください。"));
    byId("targets").disabled=true;
    try{await permit();}
    catch(error){
      const checked=byId("targetList").querySelector("input:checked");
      if(checked)checked.checked=false;
      if(error.name==="NotAllowedError")throw new UiError(t("共有は確定していません。共有先を選び直してください。"));
      throw error;
    }finally{byId("targets").disabled=false;}
    await refresh();
    return t("選んだ端末に共有しました。");
  },
  async receive() {
    const receive = pendingReceive;
    pendingReceive = undefined;
    controls.receive.disabled = true;
    try {
      const session = await receive();
      session.close();
    } catch(error) {
      pendingReceive=receive;
      controls.receive.disabled=false;
      throw error;
    }
    controls.receive.hidden=true;
    return t("閲覧設定が完了しました。この端末で暗号化されたデータを開けます。");
  },
  async saveDeviceName(){
    const input=byId("deviceDisplayName");
    try {
      const result=await client.saveRelayDisplayName(device,input.value.trim());
      setEnrollment(result.state,result.displayName);
      return t("端末の表示名を保存しました。");
    } catch(error) {
      if(error.status===400)throw new UiError(t("表示名はメールアドレス以外の48文字以内で入力してください。"));
      throw new UiError(t("表示名を保存できませんでした。状態を更新してから試してください。"));
    }
  },
  async sendRelayRequest(){
    const entered=byId("deviceDisplayName").value.trim();
    try {
      controls.sendRelayRequest.disabled=true;
      byId("relayState").textContent=t("申請を送信中…");
      const result=await client.requestRelayEnrollment(device,entered);
      const confirmed=await client.relayEnrollmentStatus(device).catch(()=>null);
      setEnrollment(confirmed?.state??result.state,confirmed?confirmed.displayName:entered);
      return "";
    } catch(error) {
      const confirmed=await client.relayEnrollmentStatus(device).catch(()=>null);
      if(confirmed?.state&&confirmed.state!=="not_requested"){
        setEnrollment(confirmed.state,confirmed.displayName);
        return "";
      }
      setEnrollment("not_requested",entered);
      if(error.status===400)throw new UiError(t("表示名はメールアドレス以外の48文字以内で入力してください。"));
      if(error.status===429)throw new UiError(t("申請が多いため、時間をおいてもう一度試してください。"));
      if(error.status===409)throw new UiError(t("端末の登録承認の設定や申請状況を管理者に確認してください。"));
      throw new UiError(t("端末登録を申請できませんでした。状態を更新してもう一度試してください。"));
    }
  },
  async recoverOwner() {
    const keyInput=byId("recoveryKey");
    const key=keyInput.value.trim().toLowerCase();
    if(!recoveryInstall || !selectedBackup) throw new UiError(t("バックアップファイルを選び、復旧コードを入力してください。"));
    try {
      await recoveryInstall(selectedBackup,key);
    } catch(error) {
      if(error.name==="NotAllowedError") throw new UiError(t("パスキー認証が完了しませんでした。もう一度試してください。"));
      throw new UiError(t("復旧できませんでした。バックアップファイルと対応する復旧コードを確認してください。"));
    } finally {
      keyInput.value="";
      updateRecoveryButton();
    }
    return refresh();
  },
};
for (const [name, action] of Object.entries(actions)) controls[name].addEventListener("click", async () => {
  const button=controls[name];
  if (locked || button.disabled) return;
  locked = true;
  try { show(await action()); }
  catch (e) { show(e instanceof UiError?e.message:t(e.name==="NotAllowedError"?"パスキー認証が完了しませんでした。もう一度試してください。":"操作を完了できませんでした")); }
  finally { locked = false; }
});
byId("setupSaved").addEventListener("change", () => {
  controls.saveInitialShare.disabled = !byId("setupSaved").checked || !initialInstall || initialSaved;
});
byId("backup").addEventListener("change", readBackupFile);
byId("recoveryKey").addEventListener("input", updateRecoveryButton);
addEventListener("pagehide", () => {
  resetRecovery(); clearSetup();
  for (const url of publicUrls.values()) URL.revokeObjectURL(url);
  publicUrls.clear();
});

async function start() {
  if (!isSecureContext || !globalThis.PublicKeyCredential) throw new UiError(t("HTTPSとパスキーに対応したブラウザが必要です"));
  identity = await loadSession();

  if (recoveryMode && !identity.recoveryDevice) throw new UiError(t("保管庫を管理する人が復旧を許可していません"));
  const key = "pv-device:" + identity.vaultId + ":" + identity.subject;
  const deviceId = recoveryMode ? identity.recoveryDevice
    : (identity.ownerDevice || localStorage.getItem(key) || crypto.randomUUID());
  if (!recoveryMode) localStorage.setItem(key, deviceId);
  device = { vaultId: identity.vaultId, deviceId };
  byId("detailVault").textContent=identity.vaultId;
  byId("detailDevice").textContent=deviceId;
  byId("detailSubject").textContent=identity.subject;
  byId("deviceDetails").hidden=false;
  for(const button of byId("deviceDetails").querySelectorAll("[data-copy]")){
    button.addEventListener("click",async()=>{
      const value=byId(button.dataset.copy);
      try{
        await navigator.clipboard.writeText(value.textContent);
        byId("deviceDetailsNotice").textContent=t("IDをコピーしました。");
      }catch{
        const range=document.createRange();
        range.selectNodeContents(value);
        const selection=getSelection();
        selection.removeAllRanges();selection.addRange(range);
        byId("deviceDetailsNotice").textContent=t("選択したIDを手動でコピーしてください。");
      }
    });
  }
  show(await refresh());
}
start().catch(e => show(e instanceof UiError?e.message:t("操作を完了できませんでした")));
