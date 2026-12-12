import { uiText } from "../src/ui-locales.mjs";
const t=(key,values)=>uiText(document.documentElement.lang,key,values);
import { createThresholdBrowserStore, createThresholdBrowserClient } from "../packages/passkey-vault-sdk/src/threshold-browser.mjs";
import { createThresholdSharingClient } from "../packages/passkey-vault-sdk/src/threshold-sharing-client.mjs";

const el = id => document.getElementById(id);
const status = el("verifyStatus");
const devices = createThresholdBrowserStore();
const sharing = createThresholdSharingClient({ devices });
const browser = createThresholdBrowserClient({ devices });
let open;
async function call(path, payload = {}) {
  const response = await fetch("/__verify/" + path, { method: "POST", redirect: "error",
    headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (!response.ok) throw Error(t("検証用の操作が拒否されました (HTTP {status})",{status:response.status}));
  return response.json();
}
async function refresh() {
  el("verifyOpen").disabled = true;
  open = undefined;
  const { subject, vaultId, pending } = await call("status");
  el("verifyKit").hidden = subject !== "lab-a";
  el("verifyAdmin").hidden = subject !== "lab-a";
  el("verifyDevices").replaceChildren(...pending.map(id => new Option(id, id)));
  el("verifyApprove").disabled = !pending.length;
  const deviceId = localStorage.getItem("pv-device:" + vaultId + ":" + subject);
  if (!deviceId) return t("先にこの端末を登録してください。");
  try { open = await browser.prepareSharedOpen({ deviceId, vaultId }, sharing); }
  catch (error) {
    if (error.status === 403 || !await devices.deviceEpoch({ deviceId, vaultId })) return t("この端末で読める持ち分がまだありません。");
    throw error;
  }
  el("verifyOpen").disabled = false;
  return t("パスキーで架空ログを開けます。");
}
async function run(action) {
  try { status.textContent = await action(); } catch (error) { status.textContent = error.message; }
}
el("verifyCheck").onclick = () => run(refresh);
el("verifyOpen").onclick = () => run(async () => {
  if (!open) return t("先にログの状態を確認してください。");
  const current = open;
  open = undefined;
  el("verifyOpen").disabled = true;
  const session = await current();
  try {
    const { publicKey, records } = await call("status");
    const result = [];
    for (const { id, row } of records) result.push(await session.open(publicKey, id, row));
    return t("復号成功：") + result.join(" / ");
  } finally { session.close(); }
});
el("verifyApprove").onclick = () => run(async () => {
  await call("approve", { deviceId: el("verifyDevices").value });
  await refresh();
  return t("Relayで端末を承認しました。端末への持ち分の共有は別に行ってください。");
});
el("verifyLoadKit").onclick = () => run(async () => {
  const { backup, recoveryKey } = await call("kit");
  const transfer = new DataTransfer();
  transfer.items.add(new File([JSON.stringify(backup)], "verify-encrypted-backup.json", { type: "application/json" }));
  el("backup").files = transfer.files;
  el("backup").dispatchEvent(new Event("input"));
  el("recoveryKey").value = recoveryKey;
  el("recoveryKey").dispatchEvent(new Event("input"));
  return t("検証用のバックアップファイルと復旧コードを入力しました。「復旧する」を押してください。");
});
