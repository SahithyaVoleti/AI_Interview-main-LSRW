"use client";

import { useEffect } from "react";

/**
 * Full-screen LSRW shell: disables Interview.AI theme/globals bleed on this route.
 */
export default function LsrwRouteShell({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const hadDark = html.classList.contains("dark");
    const hadTheme = html.getAttribute("data-theme");
    const prevBodyOverflow = body.style.overflow;
    const prevBodyFont = body.style.fontFamily;
    const prevBodyBg = body.style.backgroundColor;
    const prevBodyColor = body.style.color;

    html.classList.add("lsrw-route");
    html.classList.remove("dark");
    html.removeAttribute("data-theme");

    body.style.overflow = "hidden";
    body.style.fontFamily =
      "'Inter', system-ui, -apple-system, sans-serif";
    body.style.backgroundColor = "#f9fafb";
    body.style.color = "#4b5563";

    return () => {
      html.classList.remove("lsrw-route");
      if (hadDark) html.classList.add("dark");
      if (hadTheme) html.setAttribute("data-theme", hadTheme);
      else html.removeAttribute("data-theme");
      body.style.overflow = prevBodyOverflow;
      body.style.fontFamily = prevBodyFont;
      body.style.backgroundColor = prevBodyBg;
      body.style.color = prevBodyColor;
    };
  }, []);

  return (
    <div data-lsrw-app className="lsrw-root">
      {children}
    </div>
  );
}
