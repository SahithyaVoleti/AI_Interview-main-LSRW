import fs from "fs";
import path from "path";
import type { NextConfig } from "next";
import { syncLsrwPublic } from "./lib/syncLsrwPublic";

const lsrwSrc = path.join(__dirname, "../LSRW/src");
const repoRoot = path.join(__dirname, "..");
const lsrwPresent = fs.existsSync(lsrwSrc);

syncLsrwPublic(__dirname, repoRoot);

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function resolveLsrwApiPublicUrl(): string {
  const localEnv = parseEnvFile(path.join(__dirname, ".env.local"));
  if (localEnv.NEXT_PUBLIC_LSRW_API_URL?.trim()) {
    return localEnv.NEXT_PUBLIC_LSRW_API_URL.trim();
  }
  const serverEnv = parseEnvFile(path.join(repoRoot, "LSRW", "server", ".env"));
  const port = serverEnv.PORT?.trim() || "5001";
  return `http://127.0.0.1:${port}`;
}

const lsrwApiPublicUrl = resolveLsrwApiPublicUrl();

const nextConfig: NextConfig = {
  reactStrictMode: false,
  experimental: {
    externalDir: true,
  },
  env: {
    NEXT_PUBLIC_LSRW_API_URL: lsrwApiPublicUrl,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  turbopack: {
    resolveAlias: lsrwPresent
      ? {
          "@lsrw": lsrwSrc,
        }
      : {},
  },
  webpack: (config) => {
    const appNodeModules = path.join(__dirname, "node_modules");
    config.resolve.modules = [
      appNodeModules,
      ...(config.resolve.modules || []),
    ];
    if (lsrwPresent) {
      config.resolve.alias = {
        ...config.resolve.alias,
        "@lsrw": lsrwSrc,
      };
    }
    return config;
  },
};

export default nextConfig;
