import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
const root = fileURLToPath(new URL("..", import.meta.url));
export async function buildSharingUI(out) {
  await mkdir(out, { recursive: true });
  await cp(root + "/src/sharing/ui/index.html", out + "/devices.html");
  await cp(root + "/src/sharing/ui/devices.css", out + "/devices.css");
  await build({ absWorkingDir: root, entryPoints: ["src/sharing/ui/devices.mjs"], bundle: true,
    platform: "browser", format: "iife", outfile: out + "/devices.js" });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await buildSharingUI(resolve(process.argv[2] ?? root + "/.wrangler/sharing-ui"));
}
