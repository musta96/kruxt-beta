"use client";

import { memo, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { usePlatformAuth } from "@/contexts/platform-auth-context";
import { cn } from "@/lib/utils";
import {
  grantStatus, readGrants, readSessions, rowLimit, sessionStatus,
  type Grant, type SupportSession,
} from "./support-access";

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "Unavailable";
}

function Status({ value }: { value: string }) {
  return (
    <span className={cn(
      "rounded-badge border px-2 py-0.5 text-xs font-semibold uppercase",
      value === "active" || value === "approved" ? "border-kruxt-success/30 text-kruxt-success" :
      value === "requested" || value === "unverified" ? "border-kruxt-warning/30 text-kruxt-warning" :
      "border-border text-muted-foreground"
    )}>{value}</span>
  );
}

const RecordCard = memo(function RecordCard({ row, status }: { row: Grant | SupportSession; status: string }) {
  return (
    <article className="space-y-2 rounded-card border border-border bg-kruxt-surface p-5 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{row.gym?.name || `Gym ID: ${row.gym_id}`}</h3>
        <Status value={status} />
      </div>
      <p className="text-xs text-muted-foreground">Operator ID: {row.operator_user_id}</p>
      {"session_status" in row ? (
        <>
          <p>Justification: {row.justification || "Not recorded"}</p>
          <p className="text-muted-foreground">
            Started: {timestamp(row.started_at)} · Ended: {row.ended_at ? timestamp(row.ended_at) : "Not recorded"}
          </p>
          <p className="text-xs text-muted-foreground">Grant ID: {row.grant_id} · Session ID: {row.id}</p>
          {status === "unverified" && <p>Matching grant unavailable. Access cannot be verified.</p>}
        </>
      ) : (
        <>
          <p>Reason: {row.reason || "Not recorded"}</p>
          <p>Scope: {row.permission_scope.join(", ") || "None listed"}</p>
          <p className="text-muted-foreground">
            Starts: {row.starts_at ? timestamp(row.starts_at) : "Not set"} · Expires: {row.ends_at ? timestamp(row.ends_at) : "Not set"}
            {row.revoked_at && ` · Revoked: ${timestamp(row.revoked_at)}`}
          </p>
          <p className="text-xs text-muted-foreground">
            Created: {timestamp(row.created_at)} · Requester ID: {row.requested_by_user_id || "Not recorded"} · Grant ID: {row.id}
          </p>
        </>
      )}
    </article>
  );
});

function Records({ client }: { client: SupabaseClient }) {
  const [tab, setTab] = useState<"grants" | "sessions">("grants");
  const [filter, setFilter] = useState("");
  const [revision, setRevision] = useState(0);
  const [grants, setGrants] = useState<Grant[] | null>();
  const [sessions, setSessions] = useState<SupportSession[] | null>();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setGrants(undefined);
    setSessions(undefined);
    void readGrants(client, signal).then(
      rows => { if (!signal.aborted) setGrants(rows); },
      () => { if (!signal.aborted) setGrants(null); }
    );
    void readSessions(client, signal).then(
      rows => { if (!signal.aborted) setSessions(rows); },
      () => { if (!signal.aborted) setSessions(null); }
    );
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [client, revision]);

  const grantRows = grants?.map(row => ({ row, status: grantStatus(row, now) }));
  const sessionRows = sessions?.map(row => ({ row, status: sessionStatus(row, now) }));
  const displayed = tab === "grants" ? grantRows : sessionRows;
  const statuses = Array.from(new Set(displayed?.map(item => item.status)));
  if (filter && !statuses.includes(filter)) statuses.push(filter);
  const filtered = displayed?.filter(item => !filter || item.status === filter);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Up to {rowLimit} most recent visible records per list. Counts reflect loaded records only.
        </p>
        <button className="rounded-button border border-border px-3 py-2 text-sm hover:bg-muted"
          onClick={() => setRevision(value => value + 1)}>Refresh</button>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          ["Pending requests", grantRows?.filter(item => item.status === "requested").length],
          ["Approved now", grantRows?.filter(item => item.status === "approved").length],
          ["Active sessions", sessionRows?.filter(item => item.status === "active").length],
        ].map(([label, count]) => (
          <div className="rounded-card border border-border bg-kruxt-surface p-4" key={label}>
            <p className="text-xs font-semibold uppercase text-muted-foreground">{label}</p>
            <p className="mt-1 font-kruxt-mono text-2xl font-bold">{count ?? "—"}</p>
          </div>
        ))}
      </div>
      {(["grants", "sessions"] as const).map(key => (key === "grants" ? grants : sessions) === null && (
        <p key={key} role="alert" className="text-sm text-kruxt-danger">
          Unable to load support {key}. Refresh to try again.
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {(["grants", "sessions"] as const).map(key => (
          <button key={key} aria-pressed={tab === key} onClick={() => {
            setTab(key);
            setFilter("");
          }}
            className={cn("rounded-md px-4 py-1.5 text-sm font-medium capitalize",
              tab === key ? "bg-kruxt-platform/20 text-kruxt-platform" : "text-muted-foreground hover:text-foreground")}>
            {key}
          </button>
        ))}
        <select aria-label="Filter by status" value={filter} disabled={!displayed?.length}
          onChange={event => setFilter(event.target.value)}
          className="rounded-md border border-border bg-kruxt-surface px-3 py-1.5 text-sm capitalize">
          <option value="">All statuses</option>
          {statuses.map(status => <option key={status} value={status}>{status}</option>)}
        </select>
      </div>
      {(tab === "grants" ? grants : sessions) === undefined && <p role="status">Loading {tab}...</p>}
      {displayed?.length === 0 && <p role="status">No support {tab} visible to this account.</p>}
      {displayed?.length && filtered?.length === 0 ? <p role="status">No {tab} match this status.</p> : null}
      <div className="space-y-3">
        {filtered?.map(({ row, status }) => <RecordCard key={row.id} row={row} status={status} />)}
      </div>
    </>
  );
}

export default function SupportAccessPage() {
  const { supabase, user, platformRole, loading } = usePlatformAuth();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold font-kruxt-headline">Support Access</h1>
        <p className="mt-1 text-sm text-muted-foreground">Read-only grants and sessions visible to your account.</p>
      </div>
      {loading ? <p role="status">Checking access...</p> :
        user && platformRole ? <Records key={`${user.id}:${platformRole}`} client={supabase} /> :
        <p role="alert">A signed-in platform account is required.</p>}
    </div>
  );
}
