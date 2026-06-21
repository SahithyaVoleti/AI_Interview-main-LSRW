/**
 * API bases for LSRW (embedded in Interview.AI or standalone Vite).
 * - Interview Flask auth: port 5000
 * - LSRW Express API: port 5001 (default)
 */

function browserHost() {
  if (typeof window === "undefined") return "127.0.0.1";
  return window.location.hostname;
}

function resolvePort(envUrl, defaultPort) {
  const host = browserHost();
  const env = (envUrl || "").trim();
  const envIsLoopback = !env || /localhost|127\.0\.0\.1/i.test(env);
  const browserIsRemote = host !== "localhost" && host !== "127.0.0.1";

  if (envIsLoopback && browserIsRemote) {
    return `http://${host}:${defaultPort}`;
  }
  return env || `http://${host}:${defaultPort}`;
}

/** Interview.AI Flask backend (auth, billing, interviews). */
export function getInterviewApiBase() {
  if (typeof window === "undefined") {
    return (
      process.env.NEXT_PUBLIC_API_URL ||
      process.env.INTERNAL_BACKEND_URL ||
      "http://127.0.0.1:5000"
    );
  }
  return resolvePort(process.env.NEXT_PUBLIC_API_URL, 5000);
}

/** LSRW Express backend (attempts, LSRW-specific data). */
export function getLsrwApiBase() {
  if (typeof window === "undefined") {
    return (
      process.env.NEXT_PUBLIC_LSRW_API_URL ||
      "http://127.0.0.1:5001"
    );
  }
  return resolvePort(
    process.env.NEXT_PUBLIC_LSRW_API_URL ||
      (typeof import.meta !== "undefined" && import.meta.env?.VITE_LSRW_API_URL),
    5001
  );
}

/** @deprecated Use getInterviewApiBase for Flask; getLsrwApiBase for LSRW server. */
export function getApiBase() {
  return getInterviewApiBase();
}
