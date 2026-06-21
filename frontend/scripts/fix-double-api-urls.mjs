import fs from "fs";
import path from "path";

const APP_DIR = path.join(import.meta.dirname, "..", "app");

function walk(dir, files = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, files);
    else if (/\.(tsx|ts)$/.test(ent.name)) files.push(p);
  }
  return files;
}

const DOUBLE = /\$\{getApiUrl\('([^']+)'\)\}\1/g;

let count = 0;
for (const f of walk(APP_DIR)) {
  let s = fs.readFileSync(f, "utf8");
  const orig = s;
  s = s.replace(DOUBLE, (_, p) => `\${getApiUrl('${p}')}`);
  // Fix fetch(`getApiUrl...`) without template - use getApiUrl directly in fetch first arg
  s = s.replace(/fetch\(`\$\{getApiUrl\('([^']+)'\)\}`/g, "fetch(getApiUrl('$1')");
  s = s.replace(/fetch\(`\$\{getApiUrl\('([^']+)'\)\}\?/g, "fetch(getApiUrl('$1') + '?");
  if (s !== orig) {
    fs.writeFileSync(f, s);
    count++;
    console.log("Fixed", path.relative(APP_DIR, f));
  }
}
console.log("Fixed", count, "files");
