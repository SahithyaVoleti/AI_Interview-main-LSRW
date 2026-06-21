import fs from "fs";
import path from "path";

/**
 * Copy LSRW/public assets into frontend/public so /hero-bg.png etc. resolve in Next.js.
 */
export function syncLsrwPublic(frontendDir: string, repoRoot: string): void {
  const srcDir = path.join(repoRoot, "LSRW", "public");
  const destDir = path.join(frontendDir, "public");

  if (!fs.existsSync(srcDir)) return;
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    if (!fs.statSync(src).isFile()) continue;

    const dest = path.join(destDir, name);
    const srcMtime = fs.statSync(src).mtimeMs;
    if (!fs.existsSync(dest) || fs.statSync(dest).mtimeMs < srcMtime) {
      fs.copyFileSync(src, dest);
    }
  }
}
