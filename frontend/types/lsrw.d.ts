declare module "@/lib/lsrw/LsrwApp" {
  import type { ComponentType } from "react";

  type LsrwRootProps = {
    interviewUser?: {
      id: number;
      name: string;
      email: string;
      phone?: string;
      college_name?: string;
      branch?: string;
      domain?: string;
      year?: string;
      register_no?: string;
      photo?: string;
      plan_id?: number;
      role?: string;
    } | null;
    embeddedInInterview?: boolean;
  };

  const Root: ComponentType<LsrwRootProps>;
  export default Root;
}
