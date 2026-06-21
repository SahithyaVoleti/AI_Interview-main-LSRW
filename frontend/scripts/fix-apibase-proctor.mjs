import fs from "fs";
import path from "path";

const targets = [
  path.join(import.meta.dirname, "..", "app", "page.tsx"),
  path.join(import.meta.dirname, "..", "app", "dashboard", "page.tsx"),
];

for (const f of targets) {
  let s = fs.readFileSync(f, "utf8");
  s = s.replace(/\$\{apiBase\}(\/[^'"`\s]+)/g, (_, p) => `\${getApiUrl('${p}')}`);
  s = s.replace(/`\$\{apiBase\}`/g, "getApiBase()");
  if (!s.includes("getApiUrl") && s.includes("getApiBase")) {
    s = s.replace(
      "import { getApiBase } from '@/lib/apiBase';",
      "import { getApiBase, getApiUrl } from '@/lib/apiBase';"
    );
  }
  if (s.includes("getApiUrl") && !s.includes("getAuthHeaders")) {
    s = s.replace(
      /import \{ getApiBase(, getApiUrl)? \} from '@\/lib\/apiBase';/,
      "import { getApiBase, getApiUrl } from '@/lib/apiBase';\nimport { getAuthHeaders } from '@/lib/authToken';"
    );
  }
  fs.writeFileSync(f, s);
  console.log("Patched", path.basename(f));
}
