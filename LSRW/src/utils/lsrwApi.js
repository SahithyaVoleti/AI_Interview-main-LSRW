import { getLsrwApiBase } from "./apiBase";

async function parseJson(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || data.message || res.statusText;
    throw new Error(msg || `LSRW API error (${res.status})`);
  }
  return data;
}

/** Quick check that LSRW Express backend is up (port 5001 by default). */
export async function checkLsrwBackendHealth() {
  const res = await fetch(`${getLsrwApiBase()}/api/health`, {
    method: "GET",
    cache: "no-store",
  });
  return parseJson(res);
}

/** Persist a completed assessment to the LSRW Postgres backend. */
export async function saveLsrwAttempt(payload) {
  const res = await fetch(`${getLsrwApiBase()}/api/attempts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

/** Load recent attempts for the signed-in user (testing / history sync). */
export async function fetchLsrwAttempts({ interviewUserId, email, limit = 10 } = {}) {
  const params = new URLSearchParams();
  if (interviewUserId != null) params.set("user_id", String(interviewUserId));
  if (email) params.set("email", email);
  if (limit) params.set("limit", String(limit));
  const res = await fetch(`${getLsrwApiBase()}/api/attempts?${params}`, {
    cache: "no-store",
  });
  return parseJson(res);
}
