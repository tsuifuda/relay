import { createThresholdOwnerSetup } from "../../../packages/passkey-vault-sdk/src/threshold-owner-setup.mjs";
import { createThresholdBrowserStore } from "../../../packages/passkey-vault-sdk/src/threshold-browser.mjs";
import { createThresholdSharingClient } from "../../../packages/passkey-vault-sdk/src/threshold-sharing-client.mjs";

const byId = name => document.getElementById(name);
const status = byId("status");
const controls = Object.fromEntries([...document.querySelectorAll("button")].map(b => [b.id, b]));
const devices = createThresholdBrowserStore();
const client = createThresholdSharingClient({ devices });
const setupUrls = [];
const publicUrls = new Map();
const recoveryMode = new URLSearchParams(location.search).get("recover") === "1";
if (recoveryMode) {
  document.title = "Passkey Vault 共有サービス｜端末の復旧";
  byId("screenName").textContent = "端末の復旧";
}
let initialKit;
let initialSaved = false;
function clearSetup() {
  for (const url of setupUrls.splice(0)) URL.revokeObjectURL(url);
  for (const id of ["saveRelay", "saveReference", "saveBackup"]) byId(id).removeAttribute("href");
  initialKit = undefined;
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
let identity, device, registerFallback, targets = [], pendingShare, pendingReceive, pendingRecovery, locked = false;
function show(message) { status.textContent = message; }

function invalidateShare() {
  pendingShare = undefined;
  controls.send.disabled = true;
}
function invalidateRecovery() {
  pendingRecovery?.close();
  pendingRecovery = undefined;
  controls.recoverOwner.disabled = true;
}
async function loadSession() {
  const response = await fetch("/api/sharing/session", { method: "POST", credentials: "same-origin",
    redirect: "error", headers: { "content-type": "application/json" }, body: "{}" });
  if (!response.ok) throw Error("共有サービスにサインインしてください");
  return response.json();
}
async function refresh() {
  const current = await loadSession();
  if (current.subject !== identity.subject || current.vaultId !== identity.vaultId) throw Error("アカウントが変わりました。開き直してください");
  if (recoveryMode && current.recoveryDevice !== device.deviceId) throw Error("復旧先が変更されました。開き直してください。");
  identity = current;
  const entry = await devices.getDevice(device);
  controls.check.disabled = false;
  controls.register.disabled = !!entry;
  controls.receive.disabled = true;
  pendingReceive = undefined;
  invalidateShare();
  if (identity.setupOnly && !identity.ownerDevice) {
    controls.register.disabled = true;
    return "共有サービスの初期設定中です。";
  }
  if (!entry) return "この端末を登録してください。";
  // Proof and receiver keys are public. Never include private keys or PRF data.
  byId("registration").hidden = false;
  publicFile("saveRegistration","passkey-vault-device-registration.json","registrationDetails",{
    vaultId: entry.vaultId, deviceId: entry.deviceId, subject:identity.subject,
    proofKey: entry.proofKey, deliveryKey: entry.deliveryKey,
  });
  if (identity.setupOnly) {
    byId("setupSection").hidden = false;
    const hasShare = await devices.deviceEpoch(device) > 0;
    controls.makeSetup.disabled = hasShare || setupUrls.length > 0;
    if (hasShare) return "初回の持ち分は保存済みです。運用者が初期設定専用モードを解除してください。";
    return "初期設定専用モードです。資料を作成し、別々に保存してください。";
  }
  byId("setupSection").hidden = true;
  await client.register(device);
  const localEpoch = await devices.deviceEpoch(device);
  const isOwner = identity.ownerDevice === device.deviceId;
  byId("shareSection").hidden = !isOwner;
  const isCandidate = identity.recoveryDevice === device.deviceId && recoveryMode;
  byId("recoverSection").hidden = !(isOwner || isCandidate) || localEpoch !== 0 || !identity.reference;
  byId("promotionSection").hidden = !isCandidate || localEpoch !== identity.epoch;
  if (!byId("promotionSection").hidden) {
    publicFile("savePromotion","passkey-vault-recovered-owner.json","promotionDetails",{
      vaultId: identity.vaultId, epoch: identity.epoch, publicKey: identity.reference.publicKey,
      ownerSubject: identity.subject, ownerDevice: device.deviceId, ownerProof: entry.proofKey,
    });
  }
  controls.checkBackup.disabled = byId("recoverSection").hidden;
  if (isOwner && localEpoch === identity.epoch) {
    targets = await client.listTargets(device);
    byId("targets").replaceChildren(new Option("選択してください", ""), ...targets.map(t =>
      new Option(t.subject + " / " + t.deviceId, t.deviceId)));
    byId("targets").disabled = !targets.length;
    controls.confirm.disabled = !targets.length;
  } else {
    byId("targets").disabled = true;
    controls.confirm.disabled = true;
  }
  if (isCandidate) return localEpoch === identity.epoch
    ? "持ち分を復旧しました。運用者による共有元の切り替えを待っています。"
    : "保存済みの復旧資料を使って持ち分を戻してください。";
  if (!isOwner && localEpoch < identity.epoch) {
    try { pendingReceive = await client.prepareReceive(device, identity.epoch); }
    catch (e) { if (e.status === 403) return "登録済み。共有が届くまでお待ちください。"; throw e; }
    controls.receive.disabled = false;
    return "共有が届きました。この端末のパスキーで受け取ってください。";
  }
  return localEpoch === identity.epoch ? "この端末の持ち分は保存済みです。" : "共有元端末を設定してください。";
}
const actions = {
  async makeSetup() {
    if (!identity.setupOnly || identity.epoch !== 1 || setupUrls.length) throw Error("新規の初期設定ではありません");
    const metadata = await devices.getDevice(device);
    if (!metadata?.proofKey) throw Error("先にこの端末を登録してください");
    if (await devices.deviceEpoch(device) !== 0) throw Error("初回の持ち分はすでに保存済みです");
    const kit = await createThresholdOwnerSetup(device.vaultId);
    initialKit = { reference: kit.reference, backup: kit.backup, recoveryKey: kit.recoveryKey };
    download("saveRelay", "passkey-vault-relay-setup.json", kit.relaySetup);
    download("saveReference", "passkey-vault-sharing-reference.json", {
      reference: kit.reference, ownerSubject: identity.subject, ownerDevice: device.deviceId, ownerProof: metadata.proofKey,
    });
    download("saveBackup", "passkey-vault-encrypted-backup.json", kit.backup);
    byId("newKey").value = kit.recoveryKey;
    byId("setupDownloads").hidden = false;
    controls.copyNewKey.disabled = false;
    controls.makeSetup.disabled = true;
    return "初期設定資料を作成しました。保存したら運用者が初期設定専用モードを解除してください。";
  },
  async saveInitialShare() {
    if (!initialKit || initialSaved || !byId("setupSaved").checked) throw Error("バックアップと復旧キーを別々に保存してください");
    // Prepare offline, then require a fresh click for the passkey ceremony.
    if (!pendingRecovery) {
      pendingRecovery = await devices.prepareOwnerInstall(device, initialKit.reference, initialKit.backup, initialKit.recoveryKey);
      controls.saveInitialShare.textContent = "パスキーで初回設定を完了";
      return "持ち分を確認しました。もう一度ボタンを押して保存してください。";
    }
    const prepared = pendingRecovery;
    pendingRecovery = undefined;
    await prepared.install();
    initialSaved = true;
    clearSetup();
    await refresh();
    return "初回の持ち分をこの端末に保存しました。";
  },
  async copyNewKey() {
    const input = byId("newKey");
    try { await navigator.clipboard.writeText(input.value); return "復旧キーをコピーしました。"; }
    catch { input.select(); return "復旧キーを手動でコピーしてください。"; }
  },
  async register() {
    if (registerFallback) {
      await registerFallback();
      registerFallback = undefined;
    } else {
      const result = await devices.beginRegistration({ ...device, label: "Passkey Vault " + device.deviceId.slice(0, 64) });
      if (result.state === "needs-verification") {
        registerFallback = result.finish;
        controls.register.textContent = "パスキーで登録を完了";
        return "パスキーを作成しました。もう一度認証して登録を完了してください。";
      }
    }
    return refresh();
  },
  check: refresh,
  async confirm() {
    invalidateShare();
    const selected = targets.find(t => t.deviceId === byId("targets").value);
    if (!selected) throw Error("共有先を選んでください");
    pendingShare = await client.prepareSend(device, selected);
    controls.send.disabled = false;
    return "共有先: " + selected.subject + " / " + selected.deviceId + "。確認してからパスキーで許可してください。";
  },
  async send() {
    const permit = pendingShare;
    invalidateShare();
    await permit();
    await refresh();
    return "選んだ端末に共有しました。";
  },
  async receive() {
    const receive = pendingReceive;
    pendingReceive = undefined;
    controls.receive.disabled = true;
    const session = await receive();
    session.close();
    return "持ち分をこの端末に保存しました。";
  },
  async checkBackup() {
    invalidateRecovery();
    const file = byId("backup").files[0];
    if (!file || file.size > 2048 || !identity.reference) throw Error("対応するバックアップを選択してください");
    const key = byId("recoveryKey").value.trim().toLowerCase();
    byId("recoveryKey").value = "";
    const backup = JSON.parse(await file.text());
    pendingRecovery = await devices.prepareOwnerInstall(device, identity.reference, backup, key);
    controls.recoverOwner.disabled = false;
    return "現世代の復旧資料を確認しました。パスキーでこの端末に保存してください。";
  },
  async recoverOwner() {
    const prepared = pendingRecovery;
    pendingRecovery = undefined;
    controls.recoverOwner.disabled = true;
    await prepared.install();
    await refresh();
    return "持ち分をこの端末に復旧しました。";
  },
};
for (const [name, button] of Object.entries(controls)) button.addEventListener("click", async () => {
  if (locked || button.disabled) return;
  locked = true;
  try { show(await actions[name]()); }
  catch (e) { show(e.message || "操作を完了できませんでした"); }
  finally { locked = false; }
});
byId("targets").addEventListener("change", invalidateShare);
byId("setupSaved").addEventListener("change", () => {
  invalidateRecovery();
  controls.saveInitialShare.textContent = "パスキーで初回の持ち分を保存";
  controls.saveInitialShare.disabled = !byId("setupSaved").checked || !initialKit || initialSaved;
});
for (const name of ["backup", "recoveryKey"]) byId(name).addEventListener("input", invalidateRecovery);
addEventListener("pagehide", () => {
  invalidateRecovery(); clearSetup();
  for (const url of publicUrls.values()) URL.revokeObjectURL(url);
  publicUrls.clear();
});

async function start() {
  if (!isSecureContext || !globalThis.PublicKeyCredential) throw Error("HTTPSとパスキーに対応したブラウザが必要です");
  identity = await loadSession();
  byId("identity").textContent = identity.subject + " / " + identity.vaultId;
  if (recoveryMode && !identity.recoveryDevice) throw Error("共有サービスの運用者が復旧を許可していません");
  const key = "pv-device:" + identity.vaultId + ":" + identity.subject;
  const deviceId = recoveryMode ? identity.recoveryDevice
    : (identity.ownerDevice || localStorage.getItem(key) || crypto.randomUUID());
  if (!recoveryMode) localStorage.setItem(key, deviceId);
  device = { vaultId: identity.vaultId, deviceId };
  show(await refresh());
}
start().catch(e => show(e.message));
