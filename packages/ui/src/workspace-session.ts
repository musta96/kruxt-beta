/** Explicit workspace switching only. Never use this transport for OAuth/PKCE. */
export type Workspace = "admin" | "platform";

// Only an existing personal gym ownership can replace a delegated support grant.
export function isCurrentGymOwner(row: unknown, gymId: string, userId: string, now = Date.now()): boolean {
  const membership = message(row);
  if (!membership || !gymId || !userId || membership.gym_id !== gymId || membership.user_id !== userId ||
      membership.role !== "leader" || membership.membership_status !== "active") return false;
  const { started_at, ends_at } = membership;
  return typeof started_at === "string" && Date.parse(started_at) <= now &&
    (ends_at === null || (typeof ends_at === "string" && Date.parse(ends_at) > now));
}
// A deployment can only exchange sessions within its own reviewed pair.
const PAIRS: Record<Workspace, string>[] = [
  { admin: "https://kruxt-admin.vercel.app", platform: "https://kruxt-platform.vercel.app" },
  { admin: "https://kruxt-admin-git-codex-98-jour-30c7ab-edoardos-projects-61f55e37.vercel.app",
    platform: "https://kruxt-platform-git-codex-98-j-b7d1b8-edoardos-projects-61f55e37.vercel.app" },
];

function hostedPair(origin: string) {
  return PAIRS.find(pair => pair.admin === origin || pair.platform === origin);
}
const LOCAL: Record<Workspace, readonly string[]> = {
  admin: ["http://localhost:3000", "http://127.0.0.1:3000"],
  platform: ["http://localhost:3100", "http://127.0.0.1:3100"],
};
const RETURN_KEY = "kruxt-workspace-return-origin";
const PAIR_KEY = "kruxt-workspace-pair";
const peers = new WeakMap<Window, Window>();
const PROTOCOL = "kruxt-workspace-v1";
const TIMEOUT = 30_000;
type Identity = { id: string };
type Credentials = { access_token: string; refresh_token: string };
type Session = Credentials & { user: Identity };
export interface WorkspaceClient {
  auth: {
    getUser(): Promise<{ data: { user: Identity | null }; error: unknown }>;
    getSession(): Promise<{ data: { session: Session | null }; error: unknown }>;
    setSession(tokens: Credentials): Promise<{ error: unknown; data?: { session: Session | null } }>;
    signOut(options: { scope: "local" }): Promise<unknown>;
    onAuthStateChange(callback: (event: string, session: Session | null) => void): {
      data: { subscription: { unsubscribe(): void } };
    };
  };
}

function originOnly(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

export function trustedWorkspaceOrigin(value: string, workspace: Workspace, currentOrigin: string): string | null {
  const origin = originOnly(value);
  if (!origin) return null;
  if (hostedPair(currentOrigin)?.[workspace] === origin) return origin;
  // Local destinations are allowed only when the source is itself an approved local workspace.
  if (Object.values(LOCAL).flat().includes(currentOrigin) && LOCAL[workspace].includes(origin)) return origin;
  return null;
}

export function resolveWorkspaceOrigin(workspace: Workspace, currentOrigin: string, candidates: Array<string | undefined> = []): string {
  for (const candidate of candidates) {
    const origin = candidate && trustedWorkspaceOrigin(candidate, workspace, currentOrigin);
    if (origin) return origin;
  }
  return Object.values(LOCAL).flat().includes(currentOrigin) ? LOCAL[workspace][0] : (hostedPair(currentOrigin) ?? PAIRS[0])[workspace];
}

export function workspaceReturnOrigin(win: Window, workspace: Workspace): string | null {
  try {
    return trustedWorkspaceOrigin(win.sessionStorage.getItem(RETURN_KEY) ?? "", workspace, win.location.origin);
  } catch { return null; }
}

function project(projectUrl: string): string {
  const url = new URL(projectUrl);
  if (url.username || url.password || url.search || url.hash) throw new Error("Invalid authentication project.");
  return url.origin;
}

function destinationPath(path: string, workspace: Workspace): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /[\r\n]/.test(path)) {
    throw new Error("Invalid workspace destination.");
  }
  const url = new URL(path, "https://workspace.invalid");
  const routes = workspace === "admin" ? ["/", "/preview", "/members"] : ["/", "/tenants"];
  if (!routes.includes(url.pathname) || url.hash) {
    throw new Error("Invalid workspace destination.");
  }
  const permitted = new Set(["gymId", "supportSessionId", "source", "invite"]);
  for (const key of url.searchParams.keys()) {
    if (!permitted.has(key)) throw new Error("Invalid workspace destination.");
  }
  return url.pathname + url.search;
}

function nonce(win: Window): string {
  return Array.from(win.crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function message(data: unknown): Record<string, unknown> | null {
  return data !== null && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
}

async function verifiedSession(client: WorkspaceClient, expectedUser: string): Promise<Session> {
  const verified = await client.auth.getUser();
  if (verified.error || verified.data.user?.id !== expectedUser) throw new Error("Your sign-in changed. Switch again from the current account.");
  const local = await client.auth.getSession();
  if (local.error || !local.data.session || local.data.session.user.id !== expectedUser) throw new Error("Sign in again before switching workspaces.");
  return local.data.session;
}

export interface OpenWorkspaceOptions {
  win: Window;
  client: WorkspaceClient;
  projectUrl: string;
  workspace: Workspace;
  origin: string;
  expectedUser: string;
  prepare: () => Promise<string>;
  timeoutMs?: number;
}

function rememberPeer(win: Window, peer: Window, binding: string) {
  peers.set(win, peer);
  try { win.sessionStorage.setItem(PAIR_KEY, binding); } catch { /* Tab storage can be disabled. */ }
}

function pairBinding(win: Window) {
  try { return win.sessionStorage.getItem(PAIR_KEY); } catch { return null; }
}

function pairedTab(win: Window, origin: string, workspace: Workspace) {
  const peer = peers.get(win) ?? (workspaceReturnOrigin(win, workspace) === origin ? win.opener : null);
  return peer && !peer.closed && peer !== win && pairBinding(win) ? peer as Window : null;
}

/** Repeated switches verify the destination's own session. No credentials are exchanged. */
export function listenForWorkspaceReturn(options: {
  win: Window; client: WorkspaceClient; workspace: Workspace; projectUrl: string;
  navigate(path: string): void;
}) {
  const { win, client, workspace } = options;
  const other = workspace === "admin" ? "platform" : "admin";
  let active = true;
  let busy = false;
  async function receive(event: MessageEvent) {
    const data = message(event.data);
    if (!active || busy || !data || data.protocol !== PROTOCOL || data.type !== "resume" ||
        typeof data.nonce !== "string" || !/^[a-f0-9]{64}$/.test(data.nonce) ||
        typeof data.user !== "string" || typeof data.path !== "string" ||
        !trustedWorkspaceOrigin(event.origin, other, win.location.origin) ||
        !trustedWorkspaceOrigin(win.location.origin, workspace, win.location.origin) ||
        !data.pair || data.pair !== pairBinding(win)) return;
    // A hard reload loses the parent's WindowProxy. Only its original child
    // with the matching tab-scoped binding can restore that association.
    const peer = event.source as Window | null;
    if (!peer || peer === win || peer.closed) return;
    const known = pairedTab(win, event.origin, other);
    if (known ? known !== peer : peer.opener !== win) return;
    const reply = (type: string) => peer.postMessage({ protocol: PROTOCOL, type, nonce: data.nonce,
      project: data.project, user: data.user }, event.origin);
    busy = true;
    try {
      if (project(options.projectUrl) !== data.project) throw new Error();
      const path = destinationPath(data.path, workspace);
      await verifiedSession(client, data.user);
      if (!active || data.pair !== pairBinding(win)) return;
      peers.set(win, peer);
      options.navigate(path);
      reply("complete");
    } catch { reply("failed"); }
    finally { busy = false; }
  }
  win.addEventListener("message", receive);
  return () => { active = false; win.removeEventListener("message", receive); };
}

/** Must be called directly from a click handler, before any await. */
export function openWorkspace(options: OpenWorkspaceOptions): Promise<void> {
  const { win, client, workspace, expectedUser } = options;
  const origin = trustedWorkspaceOrigin(options.origin, workspace, win.location.origin);
  const sourceWorkspace = workspace === "admin" ? "platform" : "admin";
  if (!origin || !trustedWorkspaceOrigin(win.location.origin, sourceWorkspace, win.location.origin)) {
    return Promise.reject(new Error("This workspace address is not approved for authenticated switching."));
  }
  const binding = nonce(win);
  const projectId = project(options.projectUrl);
  const existing = pairedTab(win, origin, workspace);
  const opened = existing ?? win.open("about:blank", "_blank");
  if (!opened) return Promise.reject(new Error("The new tab was blocked. Allow pop-ups for this site and try again."));
  const child = opened;

  return new Promise<void>((resolve, reject) => {
    let done = false;
    let sent = false;
    let verifying = false;
    const cleanup = () => {
      win.removeEventListener("message", receive);
      win.removeEventListener("pagehide", abandoned);
      win.clearTimeout(timer);
      subscription.unsubscribe();
    };
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      cleanup();
      if (error) {
        if (!existing) child.close();
        reject(error);
      } else {
        if (!existing) rememberPeer(win, child, binding);
        child.focus?.();
        resolve();
      }
    };
    const abandoned = () => finish(new Error("Workspace switch cancelled."));
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (session && session.user.id !== expectedUser)) abandoned();
    });
    const timer = win.setTimeout(() => finish(new Error("Workspace switch timed out. Check the approved address and try again.")), options.timeoutMs ?? TIMEOUT);
    async function receive(event: MessageEvent) {
      const data = message(event.data);
      if (done || event.origin !== origin || event.source !== child || !data ||
          data.protocol !== PROTOCOL || data.nonce !== binding || data.project !== projectId || data.user !== expectedUser) return;
      if (data.type === "complete" && sent) { finish(); return; }
      if (data.type === "failed") {
        done = true;
        cleanup();
        reject(new Error("The destination could not verify this sign-in. Check its tab or sign in there separately."));
        return;
      }
      if (existing || (data.type !== "ready" && data.type !== "reuse") || sent || verifying) return;
      verifying = true;
      try {
        const session = await verifiedSession(client, expectedUser);
        if (done) return;
        sent = true;
        if (data.type === "reuse") {
          child.postMessage({ protocol: PROTOCOL, type: "confirmed", nonce: binding, project: projectId, user: expectedUser }, origin);
          return;
        }
        child.postMessage({ protocol: PROTOCOL, type: "credentials", nonce: binding, project: projectId, user: expectedUser,
          access_token: session.access_token, refresh_token: session.refresh_token }, origin);
      } catch { finish(new Error("Unable to verify your current sign-in. Switch again after signing in.")); }
    }
    win.addEventListener("message", receive);
    win.addEventListener("pagehide", abandoned);
    void (async () => {
      try {
        await verifiedSession(client, expectedUser);
        if (done) return;
        const path = destinationPath(await options.prepare(), workspace);
        if (done) return;
        if (existing) {
          await verifiedSession(client, expectedUser);
          if (done) return;
          sent = true;
          child.postMessage({ protocol: PROTOCOL, type: "resume", pair: pairBinding(win), nonce: binding,
            project: projectId, user: expectedUser, path }, origin);
          return;
        }
        const entry = new URL("/workspace-entry", origin);
        entry.hash = new URLSearchParams({ nonce: binding, source: win.location.origin, project: projectId, user: expectedUser, next: path }).toString();
        child.location.href = entry.href;
      } catch { finish(new Error("Unable to open this workspace. Confirm your sign-in and gym support access, then try again.")); }
    })();
  });
}

/** The route owns the lifetime; cleanup cancels pending work, including late SDK responses. */
export function receiveWorkspace(options: {
  win: Window; client: WorkspaceClient; workspace: Workspace; projectUrl: string;
  onComplete(path: string): void; onError(message: string): void; timeoutMs?: number;
}): () => void {
  const { win, client, workspace } = options;
  const params = new URLSearchParams(win.location.hash.slice(1));
  win.history.replaceState(null, "", win.location.pathname);
  const sourceWorkspace = workspace === "admin" ? "platform" : "admin";
  const source = trustedWorkspaceOrigin(params.get("source") ?? "", sourceWorkspace, win.location.origin);
  const binding = params.get("nonce") ?? "";
  const expectedUser = params.get("user") ?? "";
  const projectId = project(options.projectUrl);
  const sourceTab = win.opener as Window | null;
  let path: string;
  try { path = destinationPath(params.get("next") ?? "", workspace); } catch { options.onError("Invalid workspace destination. Return to the source tab and try again."); return () => {}; }
  if (!source || !sourceTab || sourceTab === win || !/^[a-f0-9]{64}$/.test(binding) || !expectedUser ||
      params.get("project") !== projectId || !trustedWorkspaceOrigin(win.location.origin, workspace, win.location.origin)) {
    options.onError("This workspace switch is missing its trusted source. Return to the source tab and try again.");
    return () => {};
  }
  let done = false;
  let consumed = false;
  let requested: "credentials" | "confirmed" | null = null;
  let installed = false;
  let installedToken: string | null = null;
  const opener = sourceTab;
  const envelope = { protocol: PROTOCOL, nonce: binding, project: projectId, user: expectedUser };
  const notify = (type: string) => opener.postMessage({ ...envelope, type }, source);
  const cleanup = () => {
    win.clearTimeout(timer);
    win.removeEventListener("message", receive);
    win.removeEventListener("pagehide", cancel);
    subscription.unsubscribe();
  };
  const fail = (reason: string) => {
    if (done) return;
    done = true;
    cleanup();
    notify("failed");
    options.onError(reason);
  };
  const cancel = () => fail("Workspace switch cancelled. Return to the source tab and try again.");
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || (session && session.user.id !== expectedUser)) cancel();
  });
  const timer = win.setTimeout(() => fail("Workspace switch timed out. Return to the source tab and try again."), options.timeoutMs ?? TIMEOUT);
  async function clearInstalled() {
    if (!installed) return;
    const current = await client.auth.getSession();
    if (current.data.session?.user.id === expectedUser && current.data.session.access_token === installedToken) {
      await client.auth.signOut({ scope: "local" });
    }
  }
  async function receive(event: MessageEvent) {
    const data = message(event.data);
    if (done || consumed || !requested || event.origin !== source || event.source !== opener || !data ||
        data.protocol !== PROTOCOL || data.type !== requested || data.nonce !== binding ||
        data.project !== projectId || data.user !== expectedUser) return;
    const tokens = typeof data.access_token === "string" && data.access_token &&
      typeof data.refresh_token === "string" && data.refresh_token
      ? { access_token: data.access_token, refresh_token: data.refresh_token } : null;
    if (requested === "credentials" && !tokens) return;
    consumed = true;
    try {
      const existing = await client.auth.getSession();
      if (done) return;
      if (existing.error) throw new Error("Unable to check the current destination account.");
      if (existing.data.session) {
        if (existing.data.session.user.id !== expectedUser) throw new Error("A different account is already signed in here. Sign out in this tab before switching.");
      } else {
        if (requested !== "credentials" || !tokens) throw new Error("Your destination sign-in changed. Switch again from the current account.");
        installed = true;
        installedToken = tokens.access_token;
        const result = await client.auth.setSession(tokens);
        installedToken = result.data?.session?.access_token ?? installedToken;
        if (result.error) throw new Error("The destination could not establish your sign-in.");
        if (done) { await clearInstalled(); return; }
      }
      const verified = await client.auth.getUser();
      if (done) { await clearInstalled(); return; }
      if (verified.error || verified.data.user?.id !== expectedUser) throw new Error("The destination could not verify your identity.");
      // This is non-secret navigation metadata, never a credential or PKCE verifier.
      try { win.sessionStorage.setItem(RETURN_KEY, source); } catch { /* Returning falls back to the approved alias. */ }
      rememberPeer(win, opener, binding);
      done = true;
      cleanup();
      notify("complete");
      options.onComplete(path);
    } catch (error) {
      fail(error instanceof Error ? error.message : "Workspace sign-in failed.");
      await clearInstalled();
    }
  }
  win.addEventListener("message", receive);
  win.addEventListener("pagehide", cancel);
  // A return trip normally already has a session. Ask only for confirmation
  // and recheck both identities before navigating, even if another tab changes.
  void (async () => {
    try {
      const current = await client.auth.getSession();
      if (done) return;
      if (current.error) return fail("Unable to check the current destination account.");
      if (current.data.session && current.data.session.user.id !== expectedUser) {
        return fail("A different account is already signed in here. Sign out in this tab before switching.");
      }
      requested = current.data.session ? "confirmed" : "credentials";
      notify(current.data.session ? "reuse" : "ready");
    } catch { fail("Unable to check the current destination account."); }
  })();
  return () => { if (!done) { done = true; cleanup(); } };
}
