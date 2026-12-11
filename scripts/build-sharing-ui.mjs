import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { localizeMarkup } from "../src/ui-locales.mjs";
import { uiTheme } from "../src/ui-theme.mjs";
const root = fileURLToPath(new URL("..", import.meta.url));
export async function buildSharingUI(out) {
  await mkdir(out, { recursive: true });
  const html=await readFile(root + "/src/sharing/ui/index.html","utf8");
  await writeFile(out + "/devices.html",localizeMarkup(html,"en"));
  await writeFile(out + "/devices-ja.html",html);
  await writeFile(out + "/devices.css", uiTheme + await readFile(root + "/src/sharing/ui/devices.css", "utf8"));
  await build({ absWorkingDir: root, entryPoints: ["src/sharing/ui/devices.mjs"], bundle: true,
    platform: "browser", format: "iife", outfile: out + "/devices.js" });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await buildSharingUI(resolve(process.argv[2] ?? root + "/.wrangler/sharing-ui"));
}
