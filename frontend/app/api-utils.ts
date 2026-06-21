import { getApiBase, getApiUrl } from '@/lib/apiBase';
export { getApiBase, getApiUrl } from '@/lib/apiBase';
export { apiFetch } from '@/lib/apiFetch';
export { getAuthHeaders, getToken, setToken, clearToken } from '@/lib/authToken';

/** @deprecated use getApiUrl(path) */
export function legacyApiBase(): string {
  return getApiBase() || (typeof window !== 'undefined' ? window.location.origin : 'http://backend-svc:5000');
}
