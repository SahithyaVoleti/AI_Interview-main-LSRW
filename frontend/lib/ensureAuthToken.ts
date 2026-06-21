import { getApiUrl } from "./apiBase";
import { getToken, setToken } from "./authToken";

/** Restore JWT when user_session exists but auth_token was lost (401 on protected routes). */
export async function ensureAuthSessionToken(user: {
  id: number;
  email: string;
}): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (getToken()) return true;
  if (!user?.id || !user?.email) return false;

  try {
    const res = await fetch(getApiUrl("/api/auth/session-bootstrap"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: user.id, email: user.email }),
    });
    const data = await res.json();
    if (res.ok && data?.token) {
      setToken(data.token);
      return true;
    }
  } catch {
    /* network error */
  }
  return false;
}
