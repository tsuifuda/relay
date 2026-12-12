import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildSharingUI } from "./build-sharing-ui.mjs";
import { openChrome } from "./helpers/local-chrome.mjs";
import { renameEnrollmentDevice, enrollmentRecipients, enrollmentStatus, submitEnrollment } from "../src/threshold/enrollment.mjs";
import { relayManagedRow } from "../src/threshold/management.mjs";
import { createThresholdWorker } from "../src/threshold/worker.mjs";
import { createSharingWorker } from "../src/sharing/worker.mjs";

const chrome = process.env.THRESHOLD_CHROME_BIN;
test("sharing management screens set up, revoke and promote a new browser using an offline kit", { skip: !chrome }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "pv-owner-ui-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio:"ignore" });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for(const file of ["0001_device_sharing.sql","0002_management.sql","0003_recovery_request.sql"]){
    db.exec(await readFile(new URL("../migrations-sharing/"+file,import.meta.url), "utf8"));
  }
  await buildSharingUI(dir);
  const assets = new Map(await Promise.all([
    ["/devices.html","text/html; charset=utf-8"],["/devices-ja.html","text/html; charset=utf-8"],["/devices.js","text/javascript"],["/devices.css","text/css"],
  ].map(async ([name,type]) => [name,[await readFile(join(dir,name.slice(1))),type]])));
  const issuer = "https://test-team.cloudflareaccess.com", audience = "3".repeat(64), subject = "owner";
  const auth = await generateKeyPair("RS256");
  const worker = createSharingWorker({ resolveKeys: createLocalJWKSet({
    keys: [{ ...await exportJWK(auth.publicKey), kid: "test", alg: "RS256" }],
  }) });
  const token = await new SignJWT({type:"app", email:"owner@example.invalid"}).setSubject(subject)
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({kid:"test",alg:"RS256"}).sign(auth.privateKey);
  const readerToken = await new SignJWT({type:"app",email:"reader@example.invalid"}).setSubject("reader")
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({kid:"test",alg:"RS256"}).sign(auth.privateKey);
  let origin, env;
  const requests = [];
  const tls = { key:await readFile(join(dir,"key.pem")), cert:await readFile(join(dir,"cert.pem")) };
  const server = createServer(tls, async (req,res) => {
    try {
      if(req.url==="/test-reader"){
        res.writeHead(303,{"Set-Cookie":"test-reader=1; Secure; HttpOnly; SameSite=Strict; Path=/",Location:"/devices"}).end();
        return;
      }
      const headers = new Headers({ "cf-access-jwt-assertion":req.headers.cookie?.includes("test-reader=1")?readerToken:token });
      if(req.headers["accept-language"])headers.set("accept-language",req.headers["accept-language"]);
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
    }), first: () => p.get() ?? null }; } },
    SHARING_ASSETS: { fetch(request) {
      const asset = assets.get(new URL(request.url).pathname);
      return asset ? new Response(asset[0],{headers:{"content-type":asset[1]}}) : new Response(null,{status:404});
    } },
  };
  const relayDb = new DatabaseSync(":memory:");
  t.after(()=>relayDb.close());
  for(const file of ["0001_threshold.sql","0002_management.sql","0003_enrollment_requests.sql","0004_device_enrollment_identity.sql","0005_device_display_name.sql"]){
    relayDb.exec(await readFile(new URL("../migrations-threshold/"+file,import.meta.url),"utf8"));
  }
  const relayBinding={prepare(sql){
    const statement=relayDb.prepare(sql);
    const run=(...args)=>({first:()=>statement.get(...args)??null,all:()=>({results:statement.all(...args)}),run:()=>statement.run(...args)});
    return {...run(),bind:run};
  }};
  const relayWorker=createThresholdWorker({resolveKeys:createLocalJWKSet({keys:[{...await exportJWK(auth.publicKey),kid:"test",alg:"RS256"}]})});
  const relayAudience="4".repeat(64);
  const relayToken=await new SignJWT({type:"app",email:"owner@example.invalid"}).setSubject(subject).setIssuer(issuer)
    .setAudience(relayAudience).setIssuedAt().setExpirationTime("5m")
    .setProtectedHeader({kid:"test",alg:"RS256"}).sign(auth.privateKey);
  let relayOrigin;
  const relayServer=createServer(tls,async(req,res)=>{
    try{
      const body=req.method==="POST"?await (async()=>{
        const chunks=[];for await(const chunk of req)chunks.push(chunk);return Buffer.concat(chunks);
      })():undefined;
      if(body)requests.push(JSON.parse(body));
      const headers={"cf-access-jwt-assertion":relayToken};
      if(req.headers["accept-language"])headers["accept-language"]=req.headers["accept-language"];
      if(body){headers.origin=req.headers.origin;headers["content-type"]=req.headers["content-type"];}
      const out=await relayWorker.fetch(new Request(relayOrigin+req.url,{method:req.method,headers,body}),{
        THRESHOLD_DB:relayBinding,RELAY_ENROLLMENT_ORIGIN:origin,
        RELAY_ACCESS_ORIGIN:relayOrigin,ACCESS_TEAM_ORIGIN:issuer,ACCESS_AUDIENCE:relayAudience,
        RELAY_APPROVER_SUBJECTS:subject,ENABLE_THRESHOLD_EXPERIMENT:"1",ENABLE_THRESHOLD_MANAGEMENT:"1",
        THRESHOLD_MANAGEMENT_KEY:"f3".repeat(32),
      });
      res.writeHead(out.status,Object.fromEntries(out.headers));res.end(Buffer.from(await out.arrayBuffer()));
    }catch{res.writeHead(500).end();}
  });
  relayServer.listen(0,"127.0.0.1");
  await once(relayServer,"listening");
  t.after(()=>new Promise(resolve=>{relayServer.close(resolve);relayServer.closeAllConnections();}));
  relayOrigin="https://localhost:"+relayServer.address().port;
  env = { ...base, ENABLE_SHARING_MANAGEMENT:"1", SHARING_ADMIN_SUBJECTS:subject,
    RELAY_ENROLLMENT:{async recipients(vault,ids,includeRevoked){return enrollmentRecipients(relayBinding,vault,ids,includeRevoked);},async status(vault,device){return enrollmentStatus(relayBinding,vault,device,Math.floor(Date.now()/1000));},async rename(payload){
      return renameEnrollmentDevice(relayBinding,{origin:origin,vault:(await relayManagedRow(relayBinding))?.vault_id,...payload,now:Math.floor(Date.now()/1000)});
    },async submit(payload){
      assert.deepEqual(Object.keys(payload).sort(),["request","subject"]);
      const {subject,request}=payload;
      return submitEnrollment(relayBinding,{origin,vault:(await relayManagedRow(relayBinding))?.vault_id,subject,request,
        now:Math.floor(Date.now()/1000)});
    }} };
  const flags = { localTestCertificate:true,language:"ja-JP,en;q=0.5", statusSelector:"output,#summary,#relayState,#targetStatus" };
  const first = await openChrome(t,origin+"/manage","未設定",flags);
  async function layout(browser,name,width,height){
    await browser.viewport(width,height);
    assert.equal(await browser.js("document.documentElement.scrollWidth===document.documentElement.clientWidth"),true);
    assert.equal(await browser.js("getComputedStyle(document.querySelector('.hero')).borderRadius"),width<=608?"14.4px":"20px");
    if(process.env.THRESHOLD_UI_CAPTURE)await writeFile(join(process.env.THRESHOLD_UI_CAPTURE,name+".png"),await browser.screenshot());
  }
  await layout(first,"sharing-manager-phone",390,844);
  assert.equal(await first.js("document.querySelector('h1').textContent"),"保管庫の設定・復旧");
  assert.equal(await first.js('document.getElementById("enrollment-section").hidden'),true);
  assert.equal(await first.js('document.getElementById("revoke-followup").hidden'),true);
  await layout(first,"sharing-manager-desktop",1280,900);
  await first.press("begin","初期設定を続けてください");
  await first.js('location.href="/devices"').catch(()=>{});
  await first.wait("この端末を登録してください");
  assert.equal(await first.js("document.title"),"Passkey Vault｜この端末とデータの共有");
  await layout(first,"devices-phone",390,844);
  assert.equal(await first.js('document.querySelector(".hero").innerText.includes("vault-")'),false);
  assert.equal(await first.js('document.getElementById("deviceDetails").open'),false);
  await first.js('document.getElementById("deviceDetails").open=true');
  assert.match(await first.js('document.getElementById("detailVault").textContent'),/^vault-/);
  assert.ok(await first.js('document.getElementById("detailDevice").textContent'));
  await layout(first,"devices-details-narrow",320,800);
  await first.js('document.getElementById("deviceDetails").open=false');

  assert.ok(await first.js("document.getElementById('register').getBoundingClientRect().height>=44"));
  async function register(browser, expected) {
    await browser.press("register",[expected,"もう一度認証"]);
    if ((await browser.js("document.querySelector('output').textContent")).includes("もう一度認証")) {
      await browser.press("register",expected);
    }
  }
  await register(first,"別々に保管してください");
  await first.press("makeSetup","ファイルを保存し");
  await first.downloads(dir);
  await first.js('document.getElementById("saveReference").click();');
  await first.js('document.getElementById("saveBackup").click();');
  await first.js('document.getElementById("saveRelay").click();');
  async function downloaded(name) {
    for(let i=0;i<100;i++) {
      try { return JSON.parse(await readFile(join(dir,name),"utf8")); }
      catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
      await delay(50);
    }
    throw Error("Did not download " + name);
  }
  const files = await Promise.all(["passkey-vault-sharing-reference.json","passkey-vault-encrypted-backup.json","passkey-vault-relay-setup.json"].map(downloaded));
  const key = await first.js('document.getElementById("newKey").value');
  assert.match(key,/^[a-f0-9]{64}$/);
  assert.equal(await first.js('document.getElementById("saveInitialShare").disabled'),true);
  await first.js('document.getElementById("setupSaved").click()');
  const initialAssertions=await first.count();
  await first.press("saveInitialShare","この端末の初期設定が完了しました。");
  assert.equal(await first.count(),initialAssertions+1);
  assert.equal(await first.js('document.getElementById("newKey").value'),"");
  const fillFile = (browser,id,value)=>browser.js('(() => { const input=document.getElementById('+JSON.stringify(id)+'); const files=new DataTransfer(); files.items.add(new File(['+
    JSON.stringify(JSON.stringify(value))+'],"file.json",{type:"application/json"})); input.files=files.files; })()');
  await first.js('location.href="/manage"').catch(()=>{});
  await first.wait("初期設定中");
  // Wrong artifacts are rejected before any network call.
  const requestCount=requests.length;
  await fillFile(first,"activate-file",files[1]);
  await first.press("activate","この画面で指定されたファイルを選んでください");
  assert.equal(await first.js("document.getElementById('notice').parentElement.id"),"activate-section");
  assert.equal(requests.length,requestCount);
  const relayAdmin=await openChrome(t,relayOrigin+"/manage","未設定",flags);
  await layout(relayAdmin,"relay-manager-phone",390,844);
  await fillFile(relayAdmin,"install-file",files[1]);
  await relayAdmin.press("install","この画面で指定されたファイルを選んでください");
  await fillFile(relayAdmin,"install-file",files[2]);
  await relayAdmin.press("install","反映しました");
  assert.ok(relayDb.prepare("SELECT sealed_share FROM threshold_management").get()?.sealed_share);
  await fillFile(first,"activate-file",files[0]);
  await first.press("activate","反映しました");
  await first.js('location.href="/devices"').catch(()=>{});
  await first.wait("まずこの端末の登録を申請");
  async function approveFromList(browser,displayName="管理用iPhone"){
    assert.equal(await browser.js('document.getElementById("registration").hidden'),true);
    await browser.js('document.getElementById("deviceDisplayName").value='+JSON.stringify(displayName));
    await browser.press("sendRelayRequest","申請済み。管理者の承認を待っています");
    assert.equal(await browser.js('document.getElementById("sendRelayRequest").hidden'),true);
    await browser.js('location.reload()').catch(()=>{});
    await browser.wait("申請済み。管理者の承認を待っています");
    assert.equal(await browser.js('document.getElementById("sendRelayRequest").hidden'),true);
    const code=await browser.js('document.getElementById("relayRequestCode").textContent');
    assert.match(code,/^[0-9A-F]{4}(?:-[0-9A-F]{4}){2}$/);
    await relayAdmin.click("reload");
    for(let i=0;i<100&&!await relayAdmin.js('!!document.querySelector("#enrollment-list button")');i++)await delay(20);
    assert.ok(await relayAdmin.js('document.querySelector("#enrollment-list").textContent.includes('+JSON.stringify(code)+')'));
    assert.ok(await relayAdmin.js('document.querySelector("#enrollment-list").textContent.includes('+JSON.stringify(displayName)+')'));
    assert.equal(await relayAdmin.js('document.getElementById("approve-section").hidden'),true);
    assert.doesNotMatch(await relayAdmin.js('document.querySelector("#enrollment-list").textContent'),/@example\.invalid/);
    await relayAdmin.js('window.confirm=()=>true; document.querySelector("#enrollment-list button.primary").click();');
    await relayAdmin.wait("端末登録を承認しました。データの閲覧許可は別です。");
    assert.ok(await relayAdmin.js('document.querySelector("#device-list").textContent.includes('+JSON.stringify(code)+')'));
    assert.ok(await relayAdmin.js('document.querySelector("#device-list").textContent.includes('+JSON.stringify(displayName)+')'));
  }
  await approveFromList(first);
  await first.press("check","この端末はデータを開く準備ができています");
  assert.equal(await first.js('document.getElementById("sendRelayRequest").hidden'),true);
  const reader=await openChrome(t,origin+"/test-reader","この端末を登録してください",flags);
  await register(reader,"まずこの端末の登録を申請");
  await reader.wait("まずこの端末の登録を申請");
  await first.press("check","この端末はデータを開く準備ができています");
  assert.equal(await first.js("document.querySelectorAll('#targetList input').length"),0);
  await approveFromList(reader,"仕事用iPad");
  await reader.press("check","閲覧許可待ち");
  assert.equal(await reader.js('document.getElementById("receive").hidden'),true);
  await reader.js('document.getElementById("deviceNameEditor").open=true;document.getElementById("deviceDisplayName").value="閲覧用iPad";');
  await reader.press("saveDeviceName","端末の表示名を保存しました。");
  const readerCode=await reader.js('document.getElementById("relayRequestCode").textContent');
  await first.press("check","この端末はデータを開く準備ができています");
  assert.match(await first.js('document.getElementById("targetList").textContent'),/閲覧用iPad/);
  assert.doesNotMatch(await first.js('document.getElementById("targetList").textContent'),/reader@example\.invalid/);
  assert.ok(await first.js('document.getElementById("targetList").textContent.includes('+JSON.stringify(readerCode)+')'));
  assert.equal(await first.js('document.getElementById("confirm")'),null);
  await first.js('document.querySelector("#targetList input").click()');
  await first.wait("照合コードと見比べてください");
  const beforeShare=await first.count();
  await first.press("send","選んだ端末に共有しました。");
  assert.equal(await first.count(),beforeShare+1);
  await reader.press("check","この端末での閲覧が許可されました");
  await reader.press("receive","閲覧設定が完了しました。この端末で暗号化されたデータを開けます。");
  await reader.press("check","この端末はデータを開く準備ができています");
  assert.equal(await reader.js('document.getElementById("receive").hidden'),true);
  await relayAdmin.js('window.confirm=()=>true; [...document.querySelectorAll("#device-list li")].find(x=>x.textContent.includes("管理用iPhone")).querySelector("button.danger").click();');
  await relayAdmin.wait("この画面で端末のアクセスを停止しました");
  assert.equal(await relayAdmin.js("document.querySelector('h1').textContent"),"端末の登録承認");
  assert.equal(await relayAdmin.js('document.getElementById("reserve-section").hidden'),true);
  assert.equal(await relayAdmin.js('document.getElementById("revoke-followup").hidden'),false);

  await first.js('location.href="/manage"').catch(()=>{});
  await first.wait("運用中");
  await first.js('window.confirm=()=>true; [...document.querySelectorAll("#device-list li")].find(x=>x.textContent.includes("管理用iPhone")).querySelector("button.danger").click();');
  await first.wait("この画面で端末のアクセスを停止しました");
  await first.press("reserve","復旧先の端末で復旧画面を開いてください");
  const {recovery_device}=db.prepare("SELECT recovery_device FROM sharing_management WHERE slot=1").get();
  const next = await openChrome(t,origin+"/devices?recover=1","この端末を登録してください",flags);
  assert.equal(await next.js("document.title"),"Passkey Vault｜端末の復旧");
  await register(next,"保存したバックアップファイルと復旧コード");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),true);
  const setKey=(browser,value)=>browser.js('(() => { const key=document.getElementById("recoveryKey"); key.value='+
    JSON.stringify(value)+'; key.dispatchEvent(new Event("input")); })()');
  const loadBackup=async (file)=>{
    await fillFile(next,"backup",file);
    await next.js('document.getElementById("backup").dispatchEvent(new Event("change"))');
  };
  assert.equal(await next.js('document.getElementById("recoverOwner").disabled'),true);
  await setKey(next,key);
  const startAssertions=await next.count();
  await loadBackup({...files[1],epoch:2});
  await next.wait("最新のバックアップファイル");
  assert.equal(await next.js('document.getElementById("recoverOwner").disabled'),true);
  assert.equal(await next.count(),startAssertions);
  await loadBackup(files[1]);
  for(let i=0;i<60&&await next.js('document.getElementById("recoverOwner").disabled');i++)await delay(20);
  await next.press("recoverOwner","この端末での復旧が済みました。");
  assert.equal(await next.count(),startAssertions+1);
  assert.equal(await next.js('document.getElementById("recoveryKey").value'),"");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),true);
  assert.equal(await next.js('document.getElementById("promotionSection").hidden'),true);
  assert.equal(await first.js('document.getElementById("promote").disabled'),true);
  await first.click("reload");
  for(let i=0;i<60&&await first.js('document.getElementById("promote").disabled');i++)await delay(20);
  assert.match(await first.js('document.getElementById("recovery-request").textContent'),/復旧先の申請が届きました/);
  await first.press("promote","反映しました");
  await next.js('location.href="/devices"').catch(()=>{});
  await next.wait("まずこの端末の登録を申請");
  assert.equal(await next.js('document.getElementById("shareSection").hidden'),false);
  await approveFromList(next);
  assert.equal(relayDb.prepare("SELECT revoked_at FROM threshold_device WHERE device_id=?").get(recovery_device)?.revoked_at,null);
  const english = await openChrome(t,relayOrigin+"/manage","Active",{...flags,language:"en-US,ja;q=0.5"});
  assert.equal(await english.js("document.documentElement.lang"),"en");
  assert.equal(await english.js("document.querySelector('h1').textContent"),"Device Registration Approval");
  await english.js('location.href='+JSON.stringify(origin+"/manage")).catch(()=>{});
  for(let i=0;i<100;i++){
    if(await english.js("document.querySelector('h1')?.textContent").catch(()=>null)==="Vault Setup & Recovery")break;
    await delay(30);
  }
  await english.wait("Active");
  assert.equal(await english.js("document.querySelector('h1').textContent"),"Vault Setup & Recovery");
  await english.js('location.href="/devices"').catch(()=>{});
  await english.wait("Register this device.");
  assert.equal(await english.js("document.title"),"Passkey Vault | This Device & Sharing");
  await english.viewport(320,790);
  assert.equal(await english.js("document.documentElement.scrollWidth===document.documentElement.clientWidth"),true);
  const sent = JSON.stringify(requests);
  assert.ok(!sent.includes(key) && !sent.includes(JSON.stringify(files[1])));
});
