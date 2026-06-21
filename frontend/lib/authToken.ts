const TOKEN_KEY = "auth_token";
const ADMIN_TOKEN_KEY = "admin_auth_token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return (
    sessionStorage.getItem(TOKEN_KEY) ||
    sessionStorage.getItem(ADMIN_TOKEN_KEY) ||
    localStorage.getItem(TOKEN_KEY) ||
    localStorage.getItem(ADMIN_TOKEN_KEY)
  );
}

export function setToken(token: string, isAdmin = false): void {
  if (typeof window === "undefined") return;
  const key = isAdmin ? ADMIN_TOKEN_KEY : TOKEN_KEY;
  sessionStorage.setItem(key, token);
  localStorage.setItem(key, token);
}

export function clearToken(): void {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ADMIN_TOKEN_KEY);
}

export function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}
