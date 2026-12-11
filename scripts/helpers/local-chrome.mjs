import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const poll = async (predicate, message) => {
  for (let i = 0; i < 160; i++) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  throw Error(message);
};
function stopped(child) {
  return new Promise(resolve => { child.once("exit", resolve); child.once("error", resolve); });
}
export async function openChrome(t, url, ready = "未登録", { chrome, localTestCertificate = false, statusSelector = "output", language } = {}) {
  if (localTestCertificate && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Test certificate requires loopback");
  chrome ??= process.env.THRESHOLD_CHROME_BIN;
  const profile = await mkdtemp(join(tmpdir(), "pv-rotation-"));
  const child = spawn(chrome, ["--headless", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    ...(localTestCertificate ? ["--ignore-certificate-errors"] : []), "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + profile, "about:blank"],
    { stdio: "ignore" });
  const done = stopped(child);
  t.after(async () => { child.kill(); await done; await rm(profile, { recursive: true, force: true, maxRetries: 5 }); });
  const port = await poll(async () => readFile(join(profile, "DevToolsActivePort"), "utf8")
    .then(s => s.split("\n")[0], () => null), "Chrome did not start");
  const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const ws = new WebSocket(list.find(x => x.type === "page").webSocketDebuggerUrl);
  t.after(() => ws.close());
  await once(ws, "open");
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener("message", e => {
    const reply = JSON.parse(e.data);
    pending.get(reply.id)?.(reply);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(method + " timed out")); }, 12000);
    pending.set(id, result => {
      pending.delete(id);
      clearTimeout(timer);
      if (result.error) reject(Error(method + ": " + result.error.message));
      else resolve(result.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const response = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw Error("Fixture expression failed");
    return response.result.value;
  };
  const wait = async text => {
    let status;
    await poll(async () => {
      try { status = await js("Array.from(document.querySelectorAll("+JSON.stringify(statusSelector)+")).filter(e=>!e.hidden).map(e=>e.textContent).join(' / ')"); }
      catch { return false; }
      return (Array.isArray(text) ? text : [text]).some(part => status?.includes(part));
    }, "Expected: " + text).catch(() => { throw Error("Expected " + text + ", saw " + status); });
  };
  await cdp("WebAuthn.enable");
  const { authenticatorId } = await cdp("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  if(language){
    await cdp("Network.enable");
    await cdp("Network.setExtraHTTPHeaders",{headers:{"Accept-Language":language}});
  }
  await cdp("Page.navigate", { url });
  await wait(ready);
  const click = async button => assert.equal(await js(`(() => {
    const button = document.getElementById(${JSON.stringify(button)});
    if (!button || button.disabled || button.hidden) return false;
    document.querySelector("output").textContent = "";
    button.click();
    return true;
  })()`), true, button + " was not enabled");
  return {
    click,
    js,
    viewport: (width,height) => cdp("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false}),
    screenshot: async () => Buffer.from((await cdp("Page.captureScreenshot",{format:"png"})).data,"base64"),
    downloads: path => cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path }),
    wait,
    async clickInList(code, action) {
      assert.equal(await js(`(() => {
        const row = [...document.querySelectorAll("#devices li")].find(r => r.textContent.startsWith(${JSON.stringify(code)}));
        const button = row?.querySelector('[data-action="${action}"]');
        if (!button) return false;
        document.querySelector("output").textContent = "";
        button.click();
        return true;
      })()`), true, code + " " + action);
    },
    async press(button, message) { await click(button); await wait(message); },
    async count() {
      const { credentials } = await cdp("WebAuthn.getCredentials", { authenticatorId });
      return credentials.reduce((sum, c) => sum + c.signCount, 0);
    },
    setPresence: enabled => cdp("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled }),
    async reload(message) {
      const before = await js("performance.timeOrigin");
      await cdp("Page.reload");
      await poll(async () => {
        try { return await js("performance.timeOrigin") > before; }
        catch { return false; }
      }, "Page did not reload");
      await wait(message);
    },
  };
}
