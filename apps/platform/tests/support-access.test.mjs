import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  grantStatus, sessionStatus, readGrants, readSessions, rowLimit,
} from "../src/app/(dashboard)/support-access/support-access.ts";

const now = Date.parse("2026-03-01T10:00:00Z");
const before = new Date(now - 1000).toISOString();
const after = new Date(now + 1000).toISOString();
const grant = {
  id: "g", gym_id: "gym", operator_user_id: "operator",
  starts_at: before, ends_at: after, revoked_at: null, status: "approved",
};
const session = {
  id: "s", grant_id: grant.id, gym_id: grant.gym_id, operator_user_id: grant.operator_user_id,
  session_status: "active", started_at: before, ended_at: null, grant,
};

test("grant windows distinguish approval from pending, scheduled and historical grants", () => {
  assert.equal(grantStatus(grant, now), "approved");
  assert.equal(grantStatus({ ...grant, starts_at: null, ends_at: null }, now), "approved");
  assert.equal(grantStatus(grant, now - 2000), "scheduled");
  assert.equal(grantStatus(grant, now + 1000), "expired");
  assert.equal(grantStatus({ ...grant, status: "requested" }, now), "requested");
  assert.equal(grantStatus({ ...grant, status: "requested", ends_at: before, starts_at: null }, now), "expired");
  assert.equal(grantStatus({ ...grant, revoked_at: before }, now), "revoked");
  for (const status of ["denied", "expired", "revoked"]) {
    assert.equal(grantStatus({ ...grant, status }, now + 2000), status);
  }
  assert.equal(grantStatus({ ...grant, ends_at: "invalid" }, now), "unknown");
});

test("only open sessions with a matching currently approved grant count as active", () => {
  assert.equal(sessionStatus(session, now), "active");
  assert.equal(sessionStatus(session, now + 2000), "grant expired");
  assert.equal(sessionStatus({ ...session, ended_at: before }, now), "ended");
  assert.equal(sessionStatus({ ...session, session_status: "terminated", ended_at: before }, now), "terminated");
  assert.equal(sessionStatus({ ...session, started_at: after }, now), "unknown");
  assert.equal(sessionStatus({ ...session, grant: null }, now), "unverified");
  for (const key of ["id", "gym_id", "operator_user_id"]) {
    assert.equal(sessionStatus({ ...session, grant: { ...grant, [key]: "other" } }, now), "unverified");
  }
  for (const status of ["requested", "revoked", "denied", "expired", "unexpected"]) {
    assert.notEqual(sessionStatus({ ...session, grant: { ...grant, status } }, now), "active");
  }
});

function clientFor(responses) {
  return {
    from(table) {
      assert.ok(Object.hasOwn(responses, table));
      return {
        select(fields) {
          assert.doesNotMatch(fields, /\*|metadata|actions_summary|note|!inner/);
          if (table.endsWith("sessions")) assert.match(fields, /grant:gym_support_access_grants\(.*ends_at/);
          return this;
        },
        order(column, options) {
          assert.equal(column, table.endsWith("sessions") ? "started_at" : "created_at");
          assert.equal(options.ascending, false);
          return this;
        },
        limit(n) { assert.equal(n, rowLimit); return this; },
        abortSignal(signal) { assert.ok(signal instanceof AbortSignal); return this; },
        returns() { return responses[table]; },
      };
    },
  };
}

test("independent reads preserve empty results and reject errors without leaking database details", async () => {
  const signal = new AbortController().signal;
  const responses = {
    gym_support_access_grants: { data: [], error: null },
    gym_support_access_sessions: { data: [session], error: null },
  };
  const client = clientFor(responses);
  assert.deepEqual(await readGrants(client, signal), []);
  assert.deepEqual(await readSessions(client, signal), [session]);
  responses.gym_support_access_grants = { data: null, error: { message: "private details" } };
  await assert.rejects(readGrants(client, signal), { message: "Unable to load support grants." });
  assert.deepEqual(await readSessions(client, signal), [session]);
  responses.gym_support_access_sessions = { data: null, error: null };
  await assert.rejects(readSessions(client, signal), { message: "Unable to load support sessions." });
});

test("dashboard gates reads by signed-in identity and keeps controls read-only", () => {
  const page = readFileSync(new URL("../src/app/(dashboard)/support-access/page.tsx", import.meta.url), "utf8");
  assert.match(page, /usePlatformAuth\(\)/);
  assert.match(page, /user && platformRole.*user.id.*client=\{supabase\}/);
  assert.match(page, /controller\.abort\(\)/);
  assert.match(page, /No support .*visible to this account/);
  assert.match(page, /Refresh to try again/);
  assert.doesNotMatch(page, /mockGrants|ensureOperatorGymSession|Revoke Access|>Approve<|>Deny<|\.(insert|update|upsert|delete|rpc)\(/);
});
