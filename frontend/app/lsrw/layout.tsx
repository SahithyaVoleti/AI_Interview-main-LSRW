import type { Metadata } from "next";
import "../../../LSRW/src/index.css";
import "./lsrw-isolation.css";
import LsrwRouteShell from "./LsrwRouteShell";

export const metadata: Metadata = {
  title: "English LSRW | Interview.AI",
  description: "Listening, Speaking, Reading, and Writing assessment",
};

export default function LsrwLayout({ children }: { children: React.ReactNode }) {
  return <LsrwRouteShell>{children}</LsrwRouteShell>;
}
