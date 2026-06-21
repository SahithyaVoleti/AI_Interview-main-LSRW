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

const LEGACY =
  /\$\{typeof window !== 'undefined' \? \(process\.env\.NEXT_PUBLIC_API_URL \|\| 'http:\/\/localhost:5000'\) : \(process\.env\.INTERNAL_BACKEND_URL \|\| 'http:\/\/backend:5000'\)\}/g;

const LEGACY_BARE =
  /typeof window !== 'undefined'\s*\?\s*\(process\.env\.NEXT_PUBLIC_API_URL \|\| 'http:\/\/localhost:5000'\)\s*:\s*\(process\.env\.INTERNAL_BACKEND_URL \|\| 'http:\/\/backend:5000'\)/g;

const BASE_VAR =
  /const baseUrl = typeof window !== 'undefined' \? \(process\.env\.NEXT_PUBLIC_API_URL \|\| 'http:\/\/localhost:5000'\) : \(process\.env\.INTERNAL_BACKEND_URL \|\| 'http:\/\/backend:5000'\);/g;

let count = 0;
for (const f of walk(APP_DIR)) {
  let s = fs.readFileSync(f, "utf8");
  const orig = s;

  s = s.replace(BASE_VAR, "");
  s = s.replace(LEGACY, (match, offset, str) => {
    const after = str.slice(offset + match.length);
    const m = after.match(/^(\/[^'"`\s]+)/);
    if (m) return `\${getApiUrl('${m[1]}')}`;
    return "getApiBase()";
  });
  s = s.replace(LEGACY_BARE, "getApiBase()");

  s = s.replace(/\$\{baseUrl\}(\/[^'"`\s]+)/g, (_, p) => `\${getApiUrl('${p}')}`);
  s = s.replace(/`\$\{baseUrl\}`/g, "getApiBase()");
  s = s.replace(/\$\{baseUrl\}/g, "getApiBase()");

  if (s !== orig) {
    if (!s.includes("from '@/lib/apiBase'") && !s.includes('from "@/lib/apiBase"')) {
      s = "import { getApiBase, getApiUrl } from '@/lib/apiBase';\n" + s;
    }
    fs.writeFileSync(f, s);
    count++;
    console.log("Updated", path.relative(APP_DIR, f));
  }
}
console.log("Done:", count, "files");
