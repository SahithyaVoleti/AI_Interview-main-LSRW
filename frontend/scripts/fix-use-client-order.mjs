import fs from "fs";
import path from "path";

const APP_DIR = path.join(import.meta.dirname, "..", "app");
const USE_CLIENT = /^\s*["']use client["'];?\s*$/;

function walk(dir, files = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, files);
    else if (ent.name.endsWith(".tsx")) files.push(p);
  }
  return files;
}

let count = 0;
for (const f of walk(APP_DIR)) {
  const content = fs.readFileSync(f, "utf8");
  const lines = content.split(/\r?\n/);
  const hadClient = lines.some((line) => USE_CLIENT.test(line));
  if (!hadClient) continue;

  const body = lines.filter((line) => !USE_CLIENT.test(line));
  while (body.length > 0 && body[0].trim() === "") body.shift();

  const fixed = ['"use client";', "", ...body].join("\n");
  fs.writeFileSync(f, fixed);
  count++;
  console.log("Fixed", path.relative(APP_DIR, f));
}
console.log("Done:", count, "files");
