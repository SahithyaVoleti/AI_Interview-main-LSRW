import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const frontendDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(frontendDir);
const srcDir = path.join(repoRoot, "LSRW", "public");
const destDir = path.join(frontendDir, "public");

if (!fs.existsSync(srcDir)) {
  console.warn("[sync-lsrw-public] LSRW/public not found, skipping.");
  process.exit(0);
}

if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

let copied = 0;
for (const name of fs.readdirSync(srcDir)) {
  const src = path.join(srcDir, name);
  if (!fs.statSync(src).isFile()) continue;
  const dest = path.join(destDir, name);
  const srcMtime = fs.statSync(src).mtimeMs;
  if (!fs.existsSync(dest) || fs.statSync(dest).mtimeMs < srcMtime) {
    fs.copyFileSync(src, dest);
    copied++;
  }
}

console.log(`[sync-lsrw-public] ${copied} asset(s) synced to frontend/public`);
