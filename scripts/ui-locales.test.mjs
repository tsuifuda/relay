import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { localizeMarkup, selectUiLanguage, uiText } from "../src/ui-locales.mjs";
import { managementAsset } from "../src/management-page.mjs";

test("Japanese and English honor preference order and unsupported languages fall back to English",()=>{
  for(const [header,result] of [[null,"en"],["","en"],["de-DE,fr;q=0.7","en"],["ja-JP,en;q=0.8","ja"],
    ["ja;q=0.3,en-GB;q=0.8","en"],["en;q=0.6,JA-jp;q=0.9","ja"],["ja;q=0","en"],
    ["ja;q=garbage","en"],["fr,ja;q=0.8","ja"],["en,ja","en"]]){
    assert.equal(selectUiLanguage(header),result,JSON.stringify(header));
  }
  assert.equal(uiText("en","操作できませんでした（HTTP {status}）。",{status:403}),"The action failed (HTTP 403).");
  assert.equal(uiText("ja","操作できませんでした（HTTP {status}）。",{status:403}),"操作できませんでした（HTTP 403）。");
});
test("both management pages and the device page have fully translated English markup",async()=>{
  const japanese=await readFile(new URL("../src/sharing/ui/index.html",import.meta.url),"utf8");
  const english=localizeMarkup(japanese,"en");
  assert.match(japanese,/<html lang="ja">/);
  assert.match(english,/<html lang="en">/);
  assert.match(english,/Share with this device/);
  assert.match(english,/Save service setup file/);
  assert.match(english,/Save this device’s verification file/);
  assert.match(japanese,/サービスの初期設定ファイルを保存/);
  assert.match(japanese,/この端末の確認ファイルを保存/);
  assert.match(japanese, /<label>バックアップファイル /);
  assert.match(japanese, /<label>復旧コード /);
  assert.match(english, /<label>Encrypted backup file /);
  assert.match(english, /<label>Recovery code /);
  assert.doesNotMatch(japanese, /復旧資料|復旧キー|復旧鍵/);
  assert.doesNotMatch(english,/[ぁ-龯]/u);
  for(const role of ["relay","sharing"]){
    const peer="https://test.example.invalid/manage";
    const en=managementAsset("/manage",role,peer);
    const ja=managementAsset("/manage",role,peer,"ja");
    assert.equal(en.headers.get("content-language"),"en");
    assert.equal(ja.headers.get("content-language"),"ja");
    assert.equal(en.headers.get("vary"),"Accept-Language");
    assert.doesNotMatch(await en.text(),/[ぁ-龯]/u);
    assert.match(await ja.text(),/<html lang="ja">/);
  }
});
