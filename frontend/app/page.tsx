"use client";

import dynamic from "next/dynamic";
import AppLoadingShell from "@/components/AppLoadingShell";

const HomeContent = dynamic(() => import("./home-content"), {
  loading: () => <AppLoadingShell />,
  ssr: false,
});

export default function Home() {
  return <HomeContent />;
}
