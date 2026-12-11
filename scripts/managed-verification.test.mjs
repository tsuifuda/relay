import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { buildManagedVerificationUI } from "./build-managed-verification-ui.mjs";
import { buildSharingUI } from "./build-sharing-ui.mjs";
import { managedVerificationAsset } from "./fixtures/managed-verification-assets.mjs";
import sharing from "../src/sharing/worker.mjs";

test("fictional records UI is a separate localized asset served only in verification", async t => {
  const dir = await mkdtemp(join(tmpdir(), "passkey-verification-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const product = join(dir, "product"), verification = join(dir, "verification");
  await Promise.all([buildSharingUI(product), buildManagedVerificationUI(verification)]);
  assert.deepEqual((await readdir(product)).sort(), ["devices-ja.html", "devices.css", "devices.html", "devices.js"]);
  for (const page of ["devices.html", "devices-ja.html"]) {
    const html = await readFile(join(product, page), "utf8");
    assert.equal(html, await readFile(join(verification, page), "utf8"));
    assert.doesNotMatch(html, /verifyLog|verify-read\.js|架空ログ/);
  }
  const request = (path, options = {}) => new Request("https://verification.example" + path, options);
  for (const [path, method] of [["/verify", "GET"], ["/verify.html", "GET"], ["/verify-ja.html", "GET"],
    ["/verify-read.js", "GET"], ["/__verify/records", "POST"], ["/__verify/seed", "POST"]]) {
    assert.equal((await sharing.fetch(request(path, {method}), {})).status, 404);
  }
  const assets = { fetch: async req => {
    const path = new URL(req.url).pathname;
    return new Response(await readFile(join(verification, path.slice(1)), "utf8"));
  }};
  for (const [header, language, title] of [["ja-JP,en;q=0.9", "ja", "検証用｜架空ログ"], ["fr", "en", "Verification | Test Records"]]) {
    const r = await managedVerificationAsset(request("/verify", {headers: {"Accept-Language": header}}), assets);
    assert.equal(r.headers.get("Content-Language"), language);
    assert.equal(r.headers.get("Cache-Control"), "no-store");
    assert.equal(r.headers.get("Vary"), "Accept-Language");
    assert.match(r.headers.get("Content-Security-Policy"), /script-src 'self'/);
    const html = await r.text();
    assert.ok(html.includes(title));
    assert.match(html, /href="\/devices"/);
    assert.match(html, /src="\/verify-read\.js"/);
    assert.doesNotMatch(html, /src="\/devices\.js"/);
  }
  assert.match(await (await managedVerificationAsset(request("/verify-read.js"), assets)).text(), /\/__verify\/records/);
  assert.equal(await managedVerificationAsset(request("/verify-ja.html"), assets), undefined);
  assert.equal(await managedVerificationAsset(request("/verify", {method: "POST"}), assets), undefined);
});

test("the verification migration is separate and preserves existing ciphertext", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const common = new URL("../migrations-sharing/", import.meta.url);
    for (const file of (await readdir(common)).filter(name => name.endsWith(".sql")).sort()) {
      db.exec(await readFile(new URL(file, common), "utf8"));
    }
    const table = () => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'verify_records'").get();
    assert.equal(table(), undefined);
    const sql = await readFile(new URL("../migrations-sharing-verification/0001_verify_records.sql", import.meta.url), "utf8");
    db.exec(sql);
    db.prepare("INSERT INTO verify_records(vault_id, record_id, row_json, ready) VALUES (?, ?, ?, ?)").run("vault", "record", '{"ct":"example"}', 1);
    db.exec(sql);
    assert.equal(db.prepare("SELECT row_json FROM verify_records").get().row_json, '{"ct":"example"}');
  } finally {
    db.close();
  }
});
