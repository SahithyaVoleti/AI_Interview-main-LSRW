"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../auth-context";
import { Loader2 } from "lucide-react";
import { loginPathWithReturn, LSRW_RETURN_PATH } from "@/lib/postAuthRedirect";

const LsrwRoot = dynamic(() => import("@/lib/lsrw/LsrwApp"), {
  ssr: false,
  loading: () => (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-4"
      style={{ background: "#f9fafb", color: "#4b5563" }}
    >
      <Loader2 className="animate-spin" size={32} />
      <p className="text-sm font-medium">Loading English LSRW…</p>
    </div>
  ),
});

export default function LsrwClient() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) {
      router.replace(loginPathWithReturn(LSRW_RETURN_PATH));
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div
        className="flex min-h-screen flex-col items-center justify-center gap-4"
        style={{ background: "#f9fafb", color: "#4b5563" }}
      >
        <Loader2 className="animate-spin" size={32} />
        <p className="text-sm font-medium">
          {loading ? "Loading…" : "Redirecting to sign in…"}
        </p>
      </div>
    );
  }

  return <LsrwRoot interviewUser={user} embeddedInInterview />;
}
