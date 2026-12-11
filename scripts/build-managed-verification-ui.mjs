// Build the standard sharing UI and a separate, verification-only page.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { localizeMarkup } from "../src/ui-locales.mjs";
import { buildSharingUI } from "./build-sharing-ui.mjs";

export async function buildManagedVerificationUI(out) {
  await buildSharingUI(out);
  const html = await readFile(new URL("./fixtures/managed-read.html", import.meta.url), "utf8");
  await Promise.all([
    writeFile(resolve(out, "verify.html"), localizeMarkup(html, "en")),
    writeFile(resolve(out, "verify-ja.html"), html),
    build({ entryPoints: [fileURLToPath(new URL("./fixtures/managed-read-ui.mjs", import.meta.url))],
      bundle: true, platform: "browser", format: "iife", outfile: resolve(out, "verify-read.js") }),
  ]);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await buildManagedVerificationUI(resolve(process.argv[2] ?? ".wrangler/managed-production-like/assets"));
}
