/**
 * API base URL for browser and SSR calls.
 * Set NEXT_PUBLIC_* to `same-origin` (or `/`) for Ingress-relative paths in production.
 * When unset, the browser uses the page hostname + service port (local Docker/dev).
 */

const SAME_ORIGIN = new Set(["same-origin", "/"]);

function isSameOriginMode(value: string | undefined): boolean {
  const v = (value || "").trim().toLowerCase();
  return SAME_ORIGIN.has(v);
}

/** Dev uses Next on :3000/:3001 with APIs on separate ports; everything else uses the gateway. */
function browserUsesGateway(): boolean {
  if (typeof window === "undefined") return false;
  const port = window.location.port;
  if (port === "3000" || port === "3001") return false;
  return true;
}

function internalServiceUrl(envKey: string, fallback: string): string {
  const v = (process.env[envKey] || "").trim();
  if (v) return v;
  return fallback;
}

export function getApiBase(): string {
  if (typeof window === "undefined") {
    return (
      internalServiceUrl("INTERNAL_BACKEND_URL", "http://backend-svc:5000")
    );
  }

  if (browserUsesGateway()) {
    return "";
  }

  const env = (process.env.NEXT_PUBLIC_API_URL || "").trim();
  if (isSameOriginMode(env)) {
    return "";
  }

  const host = window.location.hostname;
  const envIsLoopback = !env || /localhost|127\.0\.0\.1/i.test(env);
  const browserIsRemote = host !== "localhost" && host !== "127.0.0.1";

  if (envIsLoopback && browserIsRemote) {
    return `http://${host}:5000`;
  }

  return env || `http://${host}:5000`;
}

type RouteRule = {
  prefix: string;
  env: string;
  internalEnv: string;
  defaultPort: number;
  internalHost: string;
};

const ROUTE_TABLE: RouteRule[] = [
  { prefix: "/proctor/", env: "NEXT_PUBLIC_PROCTOR_API_URL", internalEnv: "INTERNAL_PROCTOR_URL", defaultPort: 5051, internalHost: "proctor-svc" },
  { prefix: "/api/payment/", env: "NEXT_PUBLIC_PAYMENT_API_URL", internalEnv: "INTERNAL_PAYMENT_URL", defaultPort: 5004, internalHost: "payment-svc" },
  { prefix: "/api/admin/", env: "NEXT_PUBLIC_ADMIN_API_URL", internalEnv: "INTERNAL_ADMIN_URL", defaultPort: 5003, internalHost: "admin-svc" },
  { prefix: "/api/get_problems", env: "NEXT_PUBLIC_CODE_API_URL", internalEnv: "INTERNAL_CODE_URL", defaultPort: 5006, internalHost: "code-svc" },
  { prefix: "/api/run_code", env: "NEXT_PUBLIC_CODE_API_URL", internalEnv: "INTERNAL_CODE_URL", defaultPort: 5006, internalHost: "code-svc" },
  { prefix: "/api/submit_code", env: "NEXT_PUBLIC_CODE_API_URL", internalEnv: "INTERNAL_CODE_URL", defaultPort: 5006, internalHost: "code-svc" },
  { prefix: "/api/prep_drills", env: "NEXT_PUBLIC_CODE_API_URL", internalEnv: "INTERNAL_CODE_URL", defaultPort: 5006, internalHost: "code-svc" },
  { prefix: "/api/report_violation", env: "NEXT_PUBLIC_CODE_API_URL", internalEnv: "INTERNAL_CODE_URL", defaultPort: 5006, internalHost: "code-svc" },
  { prefix: "/api/resume", env: "NEXT_PUBLIC_RESUME_API_URL", internalEnv: "INTERNAL_RESUME_URL", defaultPort: 5007, internalHost: "resume-svc" },
  { prefix: "/api/analyze", env: "NEXT_PUBLIC_RESUME_API_URL", internalEnv: "INTERNAL_RESUME_URL", defaultPort: 5007, internalHost: "resume-svc" },
  { prefix: "/resumes/", env: "NEXT_PUBLIC_RESUME_API_URL", internalEnv: "INTERNAL_RESUME_URL", defaultPort: 5007, internalHost: "resume-svc" },
  { prefix: "/api/tts", env: "NEXT_PUBLIC_MEDIA_API_URL", internalEnv: "INTERNAL_MEDIA_URL", defaultPort: 5009, internalHost: "media-svc" },
  { prefix: "/api/transcribe", env: "NEXT_PUBLIC_MEDIA_API_URL", internalEnv: "INTERNAL_MEDIA_URL", defaultPort: 5009, internalHost: "media-svc" },
  { prefix: "/api/video/", env: "NEXT_PUBLIC_MEDIA_API_URL", internalEnv: "INTERNAL_MEDIA_URL", defaultPort: 5009, internalHost: "media-svc" },
  { prefix: "/api/audio/", env: "NEXT_PUBLIC_MEDIA_API_URL", internalEnv: "INTERNAL_MEDIA_URL", defaultPort: 5009, internalHost: "media-svc" },
  { prefix: "/api/interview/", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/init_session", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/upload_resume", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/session/", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/auth/verify_face", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/auth/invalidate_face_verification", env: "NEXT_PUBLIC_INTERVIEW_API_URL", internalEnv: "INTERNAL_INTERVIEW_URL", defaultPort: 5005, internalHost: "interview-svc" },
  { prefix: "/api/auth/", env: "NEXT_PUBLIC_AUTH_API_URL", internalEnv: "INTERNAL_AUTH_URL", defaultPort: 5002, internalHost: "auth-svc" },
  { prefix: "/api/user/", env: "NEXT_PUBLIC_AUTH_API_URL", internalEnv: "INTERNAL_AUTH_URL", defaultPort: 5002, internalHost: "auth-svc" },
];

/** True when env points at a split microservice port (local Docker/K8s), not the Flask monolith. */
function isSplitServiceUrl(url: string, defaultPort: number): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const p = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return p === defaultPort;
  } catch {
    return url.includes(`:${defaultPort}`);
  }
}

/**
 * Local `npm run dev` on :3000 usually runs only `python api.py` (:5000).
 * .env often still points auth at :5002 — route those calls to the monolith.
 */
function localMonolithFallback(rule: RouteRule, configuredUrl: string): string | null {
  if (typeof window === "undefined" || browserUsesGateway()) return null;
  const port = window.location.port;
  if (port !== "3000" && port !== "3001") return null;
  if (!isSplitServiceUrl(configuredUrl, rule.defaultPort)) return null;
  return getApiBase();
}

/** Local `npm run dev` on :3000 — Flask monolith on :5000 serves all routes. */
function localDevMonolithBase(): string | null {
  if (typeof window === "undefined" || browserUsesGateway()) return null;
  const port = window.location.port;
  if (port !== "3000" && port !== "3001") return null;
  return getApiBase();
}

function resolveServiceBase(rule: RouteRule): string {
  if (typeof window === "undefined") {
    return internalServiceUrl(
      rule.internalEnv,
      `http://${rule.internalHost}:${rule.defaultPort}`
    );
  }

  if (browserUsesGateway()) {
    return "";
  }

  const localMonolith = localDevMonolithBase();
  if (localMonolith && rule.defaultPort !== 5000) {
    return localMonolith;
  }

  const runtime = (process.env[rule.env] || "").trim();
  if (isSameOriginMode(runtime)) {
    return "";
  }
  if (runtime) {
    const monolith = localMonolithFallback(rule, runtime);
    if (monolith) return monolith;
    return runtime;
  }

  const host = window.location.hostname;
  return `http://${host}:${rule.defaultPort}`;
}

export function getApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;

  if (typeof window !== "undefined" && browserUsesGateway()) {
    return cleanPath;
  }

  const rule = ROUTE_TABLE.slice()
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((r) => cleanPath.startsWith(r.prefix));

  const base = rule ? resolveServiceBase(rule) : getApiBase();
  if (!base) return cleanPath;
  return `${base.replace(/\/$/, "")}${cleanPath}`;
}
