// The Void Link the PC app carries: link.mjs, and the official node.exe that is running this script, untouched so that
// it keeps the signature of the OpenJS Foundation (checked by the desktop-app workflow).
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { build } from "esbuild";

const folder = "desktop-app/link";
mkdirSync(folder, { recursive: true });
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
await build({ entryPoints: ["desktop/embedded-main.ts"], outfile: folder + "/link.mjs", bundle: true, platform: "node", format: "esm",
  target: "node22", minify: true, legalComments: "none", define: { VOID_VERSION: JSON.stringify(version) } });
if (process.platform === "win32") copyFileSync(process.execPath, folder + "/node.exe");
