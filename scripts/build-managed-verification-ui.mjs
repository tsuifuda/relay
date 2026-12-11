// Build only fictional data UI for a separately configured verification worker.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { localizeMarkup } from "../src/ui-locales.mjs";
import { buildSharingUI } from "./build-sharing-ui.mjs";

const out = resolve(process.argv[2] ?? ".wrangler/managed-production-like/assets");
await buildSharingUI(out);
const verification = '<section><h2>導入先アプリの検証｜架空ログ</h2><p>端末管理とは別の、導入先アプリを模した検証欄です。</p>' +
  '<button id="verifyLogSeed" hidden>架空ログを保存</button> <button id="verifyLogCheck">ログの状態を確認</button> ' +
  '<button class="primary" id="verifyLogOpen" disabled>架空ログを開く</button><output role="status" id="verifyLogStatus"></output></section>';
for (const language of ["en","ja"]){
  const page=resolve(out,language==="ja"?"devices-ja.html":"devices.html");
  const html=await readFile(page,"utf8");
  await writeFile(page,html.replace('</main>',localizeMarkup(verification,language)+'</main>')
    .replace('<script defer src="/devices.js"></script>','<script defer src="/devices.js"></script><script defer src="/verify-read.js"></script>'));
}
await build({entryPoints:[fileURLToPath(new URL("./fixtures/managed-read-ui.mjs", import.meta.url))],
  bundle:true,platform:"browser",format:"iife",outfile:resolve(out,"verify-read.js")});
