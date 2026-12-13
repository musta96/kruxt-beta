"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { listenForWorkspaceReturn } from "@kruxt/ui/workspace-session";
import { createPlatformSupabaseClient } from "@/services/supabase-client";
import { PlatformAuthProvider } from "@/contexts/platform-auth-context";

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  useEffect(() => listenForWorkspaceReturn({
    win: window, client: createPlatformSupabaseClient(), workspace: "platform",
    projectUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    navigate(path) {
      router.replace(path);
      window.dispatchEvent(new CustomEvent("kruxt:tenant-return", {
        detail: new URL(path, window.location.origin).searchParams.get("gymId"),
      }));
    },
  }), [router]);
  return <PlatformAuthProvider>{children}</PlatformAuthProvider>;
}
