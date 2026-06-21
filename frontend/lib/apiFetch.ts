import { getApiUrl } from "./apiBase";
import { getAuthHeaders } from "./authToken";

/** Authenticated fetch against backend API paths (adds JWT + resolves URL). */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = path.startsWith("http") ? path : getApiUrl(path);
  const extra =
    init.headers instanceof Headers
      ? Object.fromEntries(init.headers.entries())
      : ((init.headers as Record<string, string>) ?? {});
  return fetch(url, {
    ...init,
    headers: getAuthHeaders(extra),
  });
}
