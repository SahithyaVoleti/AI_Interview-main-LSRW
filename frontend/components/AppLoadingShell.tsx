"use client";

export default function AppLoadingShell() {
  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-6 bg-[var(--background)] px-6">
      <div className="relative">
        <div className="h-14 w-14 rounded-2xl bg-indigo-600/10 animate-pulse" />
        <div className="absolute inset-0 h-14 w-14 rounded-2xl border-2 border-indigo-500 border-t-transparent animate-spin" />
      </div>
      <div className="text-center space-y-2">
        <p className="text-sm font-black uppercase tracking-[0.2em] text-indigo-600">
          Interview.AI
        </p>
        <p className="text-base font-semibold text-slate-600 dark:text-slate-300">
          Loading your workspace…
        </p>
      </div>
    </div>
  );
}
