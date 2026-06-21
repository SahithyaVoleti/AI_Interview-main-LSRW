/** Where users land after Interview.AI login when opening LSRW. */
export const LSRW_RETURN_PATH = "/lsrw";

export function sanitizeReturnPath(next: string | null | undefined): string | null {
  if (!next) return null;
  const trimmed = next.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  return trimmed;
}

export function loginPathWithReturn(next: string | null | undefined): string {
  const safe = sanitizeReturnPath(next);
  return safe ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}

export function signupPathWithReturn(next: string | null | undefined): string {
  const safe = sanitizeReturnPath(next);
  return safe ? `/signup?next=${encodeURIComponent(safe)}` : "/signup";
}

type AuthUser = { role?: string; plan_id?: number | null };

/** Post-login destination: honor ?next=, else default Interview.AI routing. */
export function resolvePostLoginPath(
  user: AuthUser,
  next: string | null | undefined
): string {
  const safe = sanitizeReturnPath(next);
  if (safe) return safe;

  if (user.role === "admin") return "/admin";
  if (!user.plan_id) return "/pricing";
  return "/dashboard";
}
