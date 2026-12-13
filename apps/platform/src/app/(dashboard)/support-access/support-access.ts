import type { SupabaseClient } from "@supabase/supabase-js";

export const rowLimit = 100;

type Identity = {
  id: string;
  gym_id: string;
  operator_user_id: string;
};

type GrantWindow = Identity & {
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  revoked_at: string | null;
};

export type Grant = GrantWindow & {
  gym: { name: string } | null;
  requested_by_user_id: string | null;
  permission_scope: string[];
  reason: string;
  created_at: string;
};

export type SupportSession = Identity & {
  gym: { name: string } | null;
  grant_id: string;
  grant: GrantWindow | null;
  session_status: string;
  justification: string;
  started_at: string;
  ended_at: string | null;
};

const windowFields = "id,gym_id,operator_user_id,status,starts_at,ends_at,revoked_at";

export async function readGrants(client: SupabaseClient, signal: AbortSignal) {
  const { data, error } = await client.from("gym_support_access_grants")
    .select(`${windowFields},requested_by_user_id,permission_scope,reason,created_at,gym:gyms(name)`)
    .order("created_at", { ascending: false })
    .limit(rowLimit)
    .abortSignal(signal)
    .returns<Grant[]>();
  if (error || !data) throw new Error("Unable to load support grants.");
  return data;
}

export async function readSessions(client: SupabaseClient, signal: AbortSignal) {
  // Left embed: a session may be visible even when its grant is not.
  const { data, error } = await client.from("gym_support_access_sessions")
    .select(`id,gym_id,operator_user_id,grant_id,session_status,justification,started_at,ended_at,gym:gyms(name),grant:gym_support_access_grants(${windowFields})`)
    .order("started_at", { ascending: false })
    .limit(rowLimit)
    .abortSignal(signal)
    .returns<SupportSession[]>();
  if (error || !data) throw new Error("Unable to load support sessions.");
  return data;
}

export function grantStatus(grant: GrantWindow, now: number) {
  if (grant.revoked_at || grant.status === "revoked") return "revoked";
  if (grant.status === "denied" || grant.status === "expired") return grant.status;
  if (grant.status !== "approved" && grant.status !== "requested") return "unknown";
  const start = grant.starts_at === null ? -Infinity : Date.parse(grant.starts_at);
  const end = grant.ends_at === null ? Infinity : Date.parse(grant.ends_at);
  if (!(start < end)) return "unknown";
  if (end <= now) return "expired";
  if (grant.status === "approved" && start > now) return "scheduled";
  return grant.status;
}

export function sessionStatus(session: SupportSession, now: number) {
  if (session.session_status === "terminated") return "terminated";
  if (session.ended_at || session.session_status === "ended") return "ended";
  if (session.session_status !== "active" || !(Date.parse(session.started_at) <= now)) return "unknown";
  const grant = session.grant;
  if (!grant || grant.id !== session.grant_id || grant.gym_id !== session.gym_id ||
      grant.operator_user_id !== session.operator_user_id) return "unverified";
  const status = grantStatus(grant, now);
  return status === "approved" ? "active" : `grant ${status}`;
}
