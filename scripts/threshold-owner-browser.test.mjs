import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildSharingUI } from "./build-sharing-ui.mjs";
import { openChrome } from "./helpers/local-chrome.mjs";
import { activateSharingOwner, promoteSharingOwner } from "./sharing-owner-config.mjs";
import { createSharingWorker } from "../src/sharing/worker.mjs";

const chrome = process.env.THRESHOLD_CHROME_BIN;
test("production sharing page creates and installs an offline kit and restores it in a fresh browser", { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "pv-owner-ui-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio:"ignore" });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(await readFile(new URL("../migrations-sharing/0001_device_sharing.sql",import.meta.url), "utf8"));
  await buildSharingUI(dir);
  const assets = new Map(await Promise.all([
    ["/devices.html","text/html; charset=utf-8"],["/devices.js","text/javascript"],["/devices.css","text/css"],
  ].map(async ([name,type]) => [name,[await readFile(join(dir,name.slice(1))),type]])));
  const issuer = "https://test-team.cloudflareaccess.com", audience = "3".repeat(64), subject = "owner";
  const auth = await generateKeyPair("RS256");
  const worker = createSharingWorker({ resolveKeys: createLocalJWKSet({
    keys: [{ ...await exportJWK(auth.publicKey), kid: "test", alg: "RS256" }],
  }) });
  const token = await new SignJWT({type:"app", email:"owner@example.invalid"}).setSubject(subject)
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({kid:"test",alg:"RS256"}).sign(auth.privateKey);
  let origin, env;
  const requests = [];
  const server = createServer({ key: await readFile(join(dir,"key.pem")), cert: await readFile(join(dir,"cert.pem")) }, async (req,res) => {
    try {
      const headers = new Headers({ "cf-access-jwt-assertion":token });
      let body;
      if (req.method === "POST") {
        headers.set("origin", req.headers.origin);
        headers.set("content-type", req.headers["content-type"]);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        body = Buffer.concat(chunks);
        requests.push(JSON.parse(body));
      }
      const reply = await worker.fetch(new Request(origin + req.url, { method:req.method, headers, body }), env);
      res.writeHead(reply.status, Object.fromEntries(reply.headers)); res.end(Buffer.from(await reply.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  origin = "https://localhost:" + server.address().port;
  const base = {
    SHARING_ORIGIN:origin, SHARING_ACCESS_TEAM_ORIGIN:issuer, SHARING_ACCESS_AUDIENCE:audience,
    SHARING_DB: { prepare(sql) { const p=db.prepare(sql); return { bind: (...args) => ({
      first: () => p.get(...args) ?? null, all: () => ({ results:p.all(...args) }),
    }) }; } },
    SHARING_ASSETS: { fetch(request) {
      const asset = assets.get(new URL(request.url).pathname);
      return asset ? new Response(asset[0],{headers:{"content-type":asset[1]}}) : new Response(null,{status:404});
    } },
  };
  env = { ...base, SHARING_SETUP_ONLY:"1", SHARING_VAULT_ID:"original-vault", SHARING_EPOCH:"1",
    SHARING_OWNER_SUBJECT:subject, SHARING_OWNER_DEVICE:"original" };
  const flags = { localTestCertificate:true };
  const first = await openChrome(t,origin+"/devices","この端末を登録してください",flags);
  async function register(browser, expected) {
    await browser.press("register",[expected,"もう一度認証"]);
    if ((await browser.js("document.querySelector('output').textContent")).includes("もう一度認証")) {
      await browser.press("register",expected);
    }
  }
  await register(first,"初期設定専用モード");
  await first.press("makeSetup","初期設定資料を作成しました");
  await first.downloads(dir);
  await first.js('document.getElementById("saveReference").click();');
  await first.js('document.getElementById("saveBackup").click();');
  async function downloaded(name) {
    for(let i=0;i<100;i++) {
      try { return JSON.parse(await readFile(join(dir,name),"utf8")); }
      catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
      await delay(50);
    }
    throw Error("Did not download " + name);
  }
  const files = await Promise.all(["passkey-vault-sharing-reference.json","passkey-vault-encrypted-backup.json"].map(downloaded));
  const key = await first.js('document.getElementById("newKey").value');
  assert.match(key,/^[a-f0-9]{64}$/);
  assert.equal(await first.js('document.getElementById("saveInitialShare").disabled'),true);
  await first.js('document.getElementById("setupSaved").click()');
  await first.press("saveInitialShare","もう一度ボタン");
  await first.press("saveInitialShare","初回の持ち分をこの端末に保存しました");
  assert.equal(await first.js('document.getElementById("newKey").value'),"");
  const active = activateSharingOwner(files[0]);
  env = { ...base, ...active };
  await first.reload("この端末の持ち分は保存済み");
  db.prepare("UPDATE sharing_device SET revoked_at=1 WHERE device_id=?").run("original");
  env = { ...env, SHARING_RECOVERY_DEVICE:"replacement" };
  const next = await openChrome(t,origin+"/devices?recover=1","この端末を登録してください",flags);
  await register(next,"保存済みの復旧資料");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),true);
  await next.js('(() => { const input=document.getElementById("backup"); const files=new DataTransfer(); '+
    'files.items.add(new File(['+JSON.stringify(JSON.stringify(files[1]))+'],"backup.json",{type:"application/json"})); input.files=files.files; '+
    'document.getElementById("recoveryKey").value='+JSON.stringify(key)+'; })()');
  await next.press("checkBackup","現世代の復旧資料を確認しました");
  await next.press("recoverOwner","持ち分をこの端末に復旧しました");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),true);
  const publicRecovery = await next.js('JSON.parse(document.getElementById("promotionDetails").textContent)');
  assert.equal(publicRecovery.ownerDevice,"replacement");
  env = { ...base, ...promoteSharingOwner(env,publicRecovery) };
  await next.js('location.href="/devices"').catch(()=>{});
  await next.wait("この端末の持ち分は保存済み");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),false);
  const sent = JSON.stringify(requests);
  assert.ok(!sent.includes(key) && !sent.includes(JSON.stringify(files[1])));
});
