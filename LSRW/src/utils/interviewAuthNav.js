/** Shared auth URLs when LSRW runs inside Interview.AI (/lsrw). */

export const LSRW_RETURN_PATH = "/lsrw";
export const INTERVIEW_DASHBOARD_PATH = "/dashboard?sync=1";

export function isEmbeddedInInterview() {
  return (
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/lsrw")
  );
}

export function interviewLoginUrl() {
  return `/login?next=${encodeURIComponent(LSRW_RETURN_PATH)}`;
}

export function interviewSignupUrl() {
  return `/signup?next=${encodeURIComponent(LSRW_RETURN_PATH)}`;
}

export function goToInterviewLogin() {
  window.location.href = interviewLoginUrl();
}

export function goToInterviewSignup() {
  window.location.href = interviewSignupUrl();
}

/** Interview.AI Next app origin (for standalone Vite LSRW). */
export function getInterviewAppOrigin() {
  if (typeof window === "undefined") return "";
  if (typeof import.meta !== "undefined" && import.meta.env?.VITE_INTERVIEW_APP_URL) {
    return String(import.meta.env.VITE_INTERVIEW_APP_URL).replace(/\/$/, "");
  }
  return window.location.origin;
}

export function interviewLoginUrlAbsolute() {
  return `${getInterviewAppOrigin()}${interviewLoginUrl()}`;
}

export function interviewSignupUrlAbsolute() {
  return `${getInterviewAppOrigin()}${interviewSignupUrl()}`;
}

export function interviewDashboardUrl() {
  if (isEmbeddedInInterview()) {
    return INTERVIEW_DASHBOARD_PATH;
  }
  return `${getInterviewAppOrigin()}${INTERVIEW_DASHBOARD_PATH}`;
}

export function goToInterviewDashboard() {
  window.location.href = interviewDashboardUrl();
}
