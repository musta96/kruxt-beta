"use client";

import { useEffect, type ReactNode } from "react";
import { listenForWorkspaceReturn } from "@kruxt/ui/workspace-session";
import { createAdminSupabaseClient, getAdminSupabasePublicConfig } from "@/services/supabase-client";
import { AuthProvider } from "@/contexts/auth-context";
import { GymProvider } from "@/contexts/gym-context";
import { ClassSeriesPendingCleanup } from "@/components/class-series-pending-cleanup";

export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => listenForWorkspaceReturn({
    win: window, client: createAdminSupabaseClient(), workspace: "admin",
    projectUrl: getAdminSupabasePublicConfig().url ?? "",
    // Rebuild gym-scoped providers when a different tenant is selected.
    navigate: path => window.location.replace(path),
  }), []);
  return (
    <AuthProvider>
      <ClassSeriesPendingCleanup />
      <GymProvider>{children}</GymProvider>
    </AuthProvider>
  );
}
