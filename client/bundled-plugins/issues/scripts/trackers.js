// The tracker connections and the issues read through them, wired to the
// CommandSlate API's sign-in broker.
//
// A connection is one tracker workspace (`linear:<org>`, `jira:<account>/
// <cloud>` per site, `github:<user>`). Connections belong to the device and
// each CommandSlate workspace picks which it shows. Jira sites share their
// sign-in's tokens. The connections and tokens live in this mod's secrets
// (the OS keychain's key); the issues read are cached in its storage, shared
// by every workspace; which connections a workspace shows and which thread
// works which issue are kept per workspace.
//
// Refresh: one at a time. A failure that may not have reached the tracker
// keeps the old refresh token for a replay. A refused grant deletes the
// tokens and shows a quiet Reconnect. A Jira site refusing a fresh token is
// that site's problem.
"use strict";

const API_BASE = "https://api.commandslate.ai";
const OAUTH_PORT = 8976;
const NOT_SET_UP = "This tracker is not available right now.";
const UNAVAILABLE = "Couldn’t reach the tracker. Try again in a moment.";
/** How far ahead of its expiry a tracker's access token is refreshed. */
const REFRESH_SKEW_SECS = 5 * 60;
/** How far back a create whose answer was lost is looked for. */
const LOST_CREATE_MINUTES = 5;
/** The most of a description the shared cache keeps; the pane reads the rest. */
const CACHED_DESCRIPTION_CHARS = 8000;

const PROVIDERS = { linear: Linear, github: GitHub, gitlab: GitLab, jira: Jira };

/** Something changed that the page shows: it draws again. */
const changes = new Set();
const changed = () => changes.forEach((fn) => fn());

// ---- the CommandSlate API (`/v1/integrations`, `/:provider/token`, `/refresh`, `/revoke`)

/** One call to the API: {status, json}; a call that did not complete is unavailable. Never log a token, code or body. */
async function apiSend(path, body) {
  let answer;
  try {
    answer = await send(body === undefined ? "GET" : "POST", `${API_BASE}${path}`, null, { Accept: "application/json" }, body);
  } catch {
    fail("unavailable", UNAVAILABLE);
  }
  return answer;
}

function apiError(status, json) {
  const code = json?.error?.code;
  const kind =
    code === "reconnect"
      ? "reconnect"
      : ["provider_not_configured", "provider_misconfigured", "unknown_provider"].includes(code)
        ? "notConfigured"
        : ["rate_limited", "provider_rate_limited"].includes(code)
          ? "rateLimited"
          : code === "provider_unavailable" || status >= 500
            ? "unavailable"
            : "failed";
  const message =
    kind === "reconnect"
      ? "This sign-in has expired or was revoked. Reconnect to keep your issues up to date."
      : // The broker takes no credentials, so a 401 or 403 reads as could-not-connect.
        kind === "failed" && (status === 401 || status === 403)
        ? "Issues could not connect just now. Try again shortly."
        : kind === "notConfigured"
          ? NOT_SET_UP
          : kind === "rateLimited"
            ? "Too many tries. Wait a minute and try again."
            : kind === "unavailable"
              ? UNAVAILABLE
              : `The request failed (${status}).`;
  return new TrackerError(kind, message);
}

/** A provider as the API lists it, or null for an entry that is not one. Only an https page is ever handed to a browser. */
function providerFrom(json) {
  const text = (k) => (typeof json?.[k] === "string" ? json[k] : null);
  const authorizeUrl = text("authorizeUrl");
  if (!authorizeUrl?.startsWith("https://")) return null;
  const fields = ["id", "name", "clientId", "scope", "redirectPath", "redirectUri"].map(text);
  if (fields.some((f) => f === null)) return null;
  const [id, name, clientId, scope, redirectPath, redirectUri] = fields;
  const extra = json.authorizeParams && typeof json.authorizeParams === "object" ? json.authorizeParams : {};
  const installUrl = text("installUrl");
  return {
    id,
    name,
    authorizeUrl,
    clientId,
    scope,
    redirectPath,
    redirectUri,
    authorizeParams: Object.entries(extra).filter(([, v]) => typeof v === "string"),
    pkce: json.pkce === "S256",
    revocable: json.revocable === true,
    installUrl: installUrl && installUrl.startsWith("https://") && installUrl.length > "https://".length ? installUrl : null,
  };
}

/** The page for one sign-in attempt. */
function authorizePage(p, state, challenge) {
  const query = [...p.authorizeParams];
  const set = (k, v) => {
    for (let i = query.length - 1; i >= 0; i--) if (query[i][0] === k) query.splice(i, 1);
    query.push([k, v]);
  };
  set("client_id", p.clientId);
  set("response_type", "code");
  set("redirect_uri", p.redirectUri);
  set("scope", p.scope);
  set("state", state);
  if (p.pkce) {
    set("code_challenge", challenge);
    set("code_challenge_method", "S256");
  }
  const pairs = query.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return `${p.authorizeUrl}${p.authorizeUrl.includes("?") ? "&" : "?"}${pairs.join("&")}`;
}

async function apiProviders() {
  const { status, json } = await apiSend("/v1/integrations");
  if (status === 200 && Array.isArray(json?.providers)) return json.providers.map(providerFrom).filter(Boolean);
  throw apiError(status, json);
}

/** Tokens as the API answers and as they are stored: {accessToken, refreshToken, expiresAt, scope}. */
function tokensFrom(json) {
  if (typeof json?.accessToken !== "string" || !json.accessToken) return null;
  return {
    access: json.accessToken,
    refresh: typeof json.refreshToken === "string" && json.refreshToken ? json.refreshToken : null,
    expiresAt: parseTime(json.expiresAt),
    scope: typeof json.scope === "string" ? json.scope : null,
  };
}

const tokensJson = (t) => ({ accessToken: t.access, refreshToken: t.refresh, expiresAt: t.expiresAt, scope: t.scope });

/** True when the expiry is known and falls within [seconds] of now. */
const expiringWithin = (t, seconds) => t.expiresAt !== null && Date.now() + seconds * 1000 >= Date.parse(t.expiresAt);

async function apiTokens(provider, route, body) {
  const { status, json } = await apiSend(`/v1/integrations/${encodeURIComponent(provider)}/${route}`, body);
  if (status !== 200) throw apiError(status, json);
  return tokensFrom(json) ?? fail("unavailable", "The tracker sent an answer CommandSlate could not read. Try again.");
}

async function apiRevoke(provider, token, hint) {
  const { status, json } = await apiSend(`/v1/integrations/${encodeURIComponent(provider)}/revoke`, { token, tokenTypeHint: hint });
  if (status !== 200) throw apiError(status, json);
}

// ---- connections and their tokens

const CONNECTIONS_KEY = "cs_integrations";
const tokensKey = (tokenId) => `cs_integration_${tokenId}`;
const flagKey = (tokenId) => `${tokensKey(tokenId)}_reconnect`;

const connectionId = (c) => `${c.provider}:${c.externalId}`;
/** Where a connection's tokens are kept: its sign-in's, else its own. */
const tokenIdOf = (c) => c.account ?? connectionId(c);

const T = {
  loaded: null,
  providers: [],
  providersFailed: false,
  connections: [],
  /** By connection id: connected, needsReconnect or noAccess. */
  statuses: new Map(),
  /** The provider whose sign-in is waiting on the browser. */
  connecting: null,
  cancelled: false,
  error: null,
  /** Connections whose last read did not get through. */
  unavailable: new Set(),
  /** GitHub connections whose app is installed nowhere. */
  notInstalled: new Set(),
};

const signedIn = (c) => (c.noAccess ? "noAccess" : "connected");

/** [tokenId]'s tokens, or null when there are none or they can't be read; rejects when the keychain did not answer. */
async function storedTokens(tokenId) {
  const raw = await cs.secrets.get(tokensKey(tokenId));
  try {
    return raw ? tokensFrom(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

const storeTokens = (tokenId, t) => cs.secrets.set(tokensKey(tokenId), JSON.stringify(tokensJson(t)));

function connectionFrom(json) {
  if (![json?.provider, json?.externalId, json?.label].every((v) => typeof v === "string")) return null;
  return {
    provider: json.provider,
    externalId: json.externalId,
    label: json.label,
    connectedAt: parseTime(json.connectedAt) ?? new Date(0).toISOString(),
    account: typeof json.account === "string" ? json.account : null,
    accountLabel: typeof json.accountLabel === "string" ? json.accountLabel : null,
    noAccess: json.noAccess === true,
  };
}

function connectionJson(c) {
  const out = { provider: c.provider, externalId: c.externalId, label: c.label, connectedAt: c.connectedAt };
  if (c.account) out.account = c.account;
  if (c.accountLabel) out.accountLabel = c.accountLabel;
  if (c.noAccess) out.noAccess = true;
  return out;
}

/** The last connection gone leaves nothing behind. */
const saveConnections = (list) => (list.length ? cs.secrets.set(CONNECTIONS_KEY, JSON.stringify(list.map(connectionJson))) : cs.secrets.delete(CONNECTIONS_KEY));

/**
 * Reads the connections once. A connection whose tokens are gone, or that is
 * flagged, needs a reconnect. A read the host did not answer fails this load
 * and leaves nothing remembered, so the next load reads again: never "no
 * connections" (the connect page) or "sign in again" for a keychain that was
 * only slow.
 */
function load() {
  if (T.loaded) return T.loaded;
  const loading = (async () => {
    const raw = await cs.secrets.get(CONNECTIONS_KEY);
    let list = [];
    try {
      list = raw ? JSON.parse(raw).map(connectionFrom).filter(Boolean) : [];
    } catch {
      // Unreadable: the operator connects again.
      list = [];
    }
    const statuses = new Map();
    for (const c of list) {
      const tokenId = tokenIdOf(c);
      const flagged = (await cs.secrets.get(flagKey(tokenId))) === "1";
      statuses.set(connectionId(c), flagged || !(await storedTokens(tokenId)) ? "needsReconnect" : signedIn(c));
    }
    for (const [id, status] of statuses) T.statuses.set(id, status);
    T.connections = list;
  })();
  T.loaded = loading;
  loading.catch(() => {
    if (T.loaded === loading) T.loaded = null;
  });
  return loading;
}

/** Asks the API which trackers there are. */
async function loadProviders() {
  await load();
  try {
    T.providers = await apiProviders();
    T.providersFailed = false;
  } catch {
    T.providersFailed = true;
  }
}

const connectionById = (id) => T.connections.find((c) => connectionId(c) === id) ?? null;
const connectionIds = () => T.connections.map(connectionId);

/** A tracker's name as the operator knows it (`Linear`), else its id. */
function providerName(provider) {
  return T.providers.find((p) => p.id === provider)?.name ?? { linear: "Linear", github: "GitHub", gitlab: "GitLab", jira: "Jira" }[provider] ?? provider;
}

// ---- workspace files

const wsKey = (dir, key) => `ws:${dir}:${key}`;

/** The connections [dir] shows. One that never chose shows every connection there is. */
async function selected(dir) {
  const saved = await cs.storage.get(wsKey(dir, "connections"));
  return new Set(Array.isArray(saved?.selected) ? saved.selected.filter((id) => typeof id === "string") : connectionIds());
}

function setShown(dir, id, shown) {
  return serial(wsKey(dir, "connections"), async () => {
    const next = await selected(dir);
    if (shown) next.add(id);
    else next.delete(id);
    await cs.storage.set(wsKey(dir, "connections"), { selected: [...next].sort() });
  });
}

/**
 * The cache as last written by this frame, which is the only writer: it is
 * read from storage once, at start, and a write the storage refuses still
 * shows, so a full or stuck store never freezes the list or its counts.
 */
let cacheHeld = null;

async function cacheJson() {
  if (cacheHeld) return cacheHeld;
  const json = await cs.storage.get("cache");
  cacheHeld ??= json && typeof json === "object" ? json : {};
  return cacheHeld;
}

/** The cached issues by connection, and when they were last read. */
async function readCache() {
  const json = await cacheJson();
  const issues = json?.issues && typeof json.issues === "object" ? json.issues : {};
  return { issues, fetchedAt: parseTime(json?.fetchedAt) ? json.fetchedAt : null };
}

/** The most of the plugin's storage (4 MB for every key together) the cache may take, in JSON characters. */
const CACHE_BUDGET_CHARS = 2 * 1024 * 1024;
/** The shorter descriptions tried, in turn, when the cache is over its budget; the pane reads the rest. */
const TRIMMED_DESCRIPTION_CHARS = [2000, 500, 0];

/**
 * [issues] (by connection) cut to fit [budget]: descriptions shortened first,
 * then the least recently updated rows dropped, whatever their connection, so
 * the newest always stay. Changes [issues] and answers it.
 */
function fitCache(issues, budget = CACHE_BUDGET_CHARS) {
  const size = () => JSON.stringify(issues).length;
  if (size() <= budget) return issues;
  for (const cap of TRIMMED_DESCRIPTION_CHARS) {
    for (const [id, list] of Object.entries(issues)) {
      if (!Array.isArray(list)) continue;
      issues[id] = list.map((row) =>
        typeof row?.description === "string" && row.description.length > cap ? { ...row, description: cap ? `${row.description.slice(0, cap)}…` : null } : row,
      );
    }
    if (size() <= budget) return issues;
  }
  const rows = Object.entries(issues).flatMap(([id, list]) => (Array.isArray(list) ? list.map((row) => ({ id, row, at: Date.parse(parseTime(row?.updatedAt) ?? 0) || 0 })) : []));
  rows.sort((a, b) => a.at - b.at);
  let over = size() - budget;
  const gone = new Set();
  for (const r of rows) {
    if (over <= 0) break;
    gone.add(r.row);
    over -= JSON.stringify(r.row).length + 1;
  }
  for (const [id, list] of Object.entries(issues)) if (Array.isArray(list)) issues[id] = list.filter((row) => !gone.has(row));
  return issues;
}

/** Changes the cache, merged with what is held; with [at], marked as read then. Kept to its budget. */
function mergeCache(change, at) {
  return serial("cache", async () => {
    const old = await cacheJson();
    const issues = old?.issues && typeof old.issues === "object" ? { ...old.issues } : {};
    change(issues);
    const next = { fetchedAt: at ?? old?.fetchedAt ?? null, issues: fitCache(issues) };
    cacheHeld = next;
    // Not kept for the next start this time; what was read still shows now.
    await cs.storage.set("cache", next).catch((e) => cs.log(`saving the issues cache: ${e?.message ?? e}`));
  });
}

/** An issue as the shared cache keeps it: its description cut short. */
function cachedRow(issue) {
  const row = { ...issue };
  delete row.threadId;
  if (typeof row.description === "string" && row.description.length > CACHED_DESCRIPTION_CHARS) row.description = `${row.description.slice(0, CACHED_DESCRIPTION_CHARS)}…`;
  return row;
}

/** Writes [read] by connection id, keeping every other connection's. */
const writeCache = (read) => mergeCache((issues) => Object.assign(issues, read), new Date().toISOString());

/** Drops the cached issues of connections that are gone. */
const dropCached = (gone) => mergeCache((issues) => gone.forEach((id) => delete issues[id]));

/** Every issue-thread link as stored. */
async function linkRecords(dir) {
  const saved = await cs.storage.get(wsKey(dir, "links"));
  return Array.isArray(saved) ? saved.filter((l) => l && typeof l === "object") : [];
}

const writeLinks = (dir, records) => cs.storage.set(wsKey(dir, "links"), records);

/** Changes the link of [threadId] in [dir], if there is one. */
function updateLink(dir, threadId, change) {
  return serial(wsKey(dir, "links"), async () => {
    const records = await linkRecords(dir);
    const record = records.find((l) => l.threadId === threadId);
    if (!record) return;
    change(record);
    await writeLinks(dir, records);
  });
}

/** Records that [threadId] works [issue], every other link kept as read. The branch heads are filled in after. */
function link(dir, threadId, issue) {
  if (!isIssue(issue)) return Promise.reject(new Error("not an issue"));
  return serial(wsKey(dir, "links"), async () => {
    const connection = issue.connectionId ?? "";
    const one = {
      threadId,
      provider: issue.provider,
      issueId: issue.id,
      key: issue.key,
      connectionId: connection,
      teamId: issue.teamId ?? null,
      workspaceKey: connection || `${issue.provider}:${issue.workspaceId ?? issue.workspace ?? ""}`,
      startHeads: {},
      movedFromStateId: null,
      done: false,
    };
    const records = (await linkRecords(dir)).filter((l) => l.threadId !== threadId);
    records.push(one);
    await writeLinks(dir, records);
  });
}

// ---- tokens

async function markNeedsReconnect(tokenId) {
  await cs.secrets.delete(tokensKey(tokenId)).catch(() => undefined);
  await cs.secrets.set(flagKey(tokenId), "1").catch(() => undefined);
  for (const c of T.connections) if (tokenIdOf(c) === tokenId) T.statuses.set(connectionId(c), "needsReconnect");
  changed();
}

/** A usable access token for [c], refreshed near expiry or, with [force], regardless; null when a reconnect is needed. */
async function accessToken(c, force) {
  const tokenId = tokenIdOf(c);
  const tokens = await storedTokens(tokenId);
  if (!tokens) return null;
  if (!force && !expiringWithin(tokens, REFRESH_SKEW_SECS)) return tokens.access;
  // One refresh grant at a time: a rotating refresh token is spent by its first use.
  return serial("refresh", async () => {
    // Another caller may have refreshed while this one waited.
    const current = await storedTokens(tokenId);
    if (!current) return null;
    if (current.access !== tokens.access) return current.access;
    const expired = expiringWithin(current, 0);
    if (!current.refresh) {
      if (expired) {
        await markNeedsReconnect(tokenId);
        return null;
      }
      return current.access;
    }
    try {
      const fresh = await apiTokens(c.provider, "refresh", { refreshToken: current.refresh });
      // Rotation: the new refresh token replaces the old one, when sent.
      const merged = { ...fresh, refresh: fresh.refresh ?? current.refresh, scope: fresh.scope ?? current.scope };
      await storeTokens(tokenId, merged).catch(() => undefined);
      return merged.access;
    } catch (e) {
      if (kindOf(e) === "reconnect") {
        await markNeedsReconnect(tokenId);
        return null;
      }
      // The old tokens stay, so the next try replays the same refresh token.
      if (!expired) return current.access;
      throw e;
    }
  });
}

/**
 * The tracker refuses a fresh token for [c]. Linear and GitHub go to
 * Reconnect. A Jira site is checked against its sign-in's sites: one no
 * longer listed has no access, and the tokens are kept.
 */
async function siteRefused(c, fresh) {
  const tokenId = tokenIdOf(c);
  if (!c.account) {
    await markNeedsReconnect(tokenId);
    return "reconnect";
  }
  let who;
  try {
    who = await PROVIDERS[c.provider].account(fresh);
  } catch {
    return "unavailable";
  }
  if (!who.sites || `${c.provider}:${who.id}` !== tokenId) return "unavailable";
  const listed = who.sites.map((s) => `${c.provider}:${who.id}/${s.id}`);
  for (const one of T.connections.filter((x) => tokenIdOf(x) === tokenId)) {
    one.noAccess = !listed.includes(connectionId(one));
    if (T.statuses.get(connectionId(one)) !== "needsReconnect") T.statuses.set(connectionId(one), signedIn(one));
  }
  await saveConnections(T.connections).catch(() => undefined);
  changed();
  return "unavailable";
}

/** A read's refusal: "reconnect" (signed out, or no such connection) or "unavailable". */
const refusal = (kind) => new TrackerError(kind, kind === "reconnect" ? "Sign in to the tracker again." : "Couldn’t reach the tracker.");

/** Runs [call] with [id]'s token, refreshing once on a refusal and then treating the connection as refused. */
async function withToken(id, call) {
  await load();
  const c = connectionById(id);
  if (!c) throw refusal("reconnect");
  const token = await accessToken(c, false).catch(() => {
    throw refusal("unavailable");
  });
  if (!token) throw refusal("reconnect");
  try {
    return await call(c, token);
  } catch (e) {
    if (kindOf(e) !== "unauthorized") throw refusal("unavailable");
  }
  const fresh = await accessToken(c, true).catch(() => {
    throw refusal("unavailable");
  });
  if (!fresh) throw refusal("reconnect");
  try {
    return await call(c, fresh);
  } catch (e) {
    if (kindOf(e) === "unauthorized") throw refusal(await siteRefused(c, fresh));
    throw refusal("unavailable");
  }
}

/**
 * withToken for a write: a refused token is refreshed once (nothing was
 * done), then the site is treated as refused. Throws "reconnect", "failed"
 * (nothing was done) or "uncertain" (it may have been).
 */
async function writeWithToken(id, call) {
  await load();
  const c = connectionById(id);
  if (!c || c.noAccess) fail("reconnect");
  const token = await accessToken(c, false).catch(() => fail("failed"));
  if (!token) fail("reconnect");
  try {
    return await call(c, token);
  } catch (e) {
    if (kindOf(e) !== "unauthorized") fail(kindOf(e) === "uncertain" ? "uncertain" : "failed");
  }
  const fresh = await accessToken(c, true).catch(() => fail("failed"));
  if (!fresh) fail("reconnect");
  try {
    return await call(c, fresh);
  } catch (e) {
    if (kindOf(e) === "unauthorized") fail((await siteRefused(c, fresh)) === "reconnect" ? "reconnect" : "failed");
    fail(kindOf(e) === "uncertain" ? "uncertain" : "failed");
  }
}

// ---- connecting

/**
 * A tracker sign-in: the page opened in the browser, the code traded by
 * the API, the account (and Jira sites) it opened read, and those shown in
 * [dir]. Re-signing an existing one refreshes it. Ends with T.error set to
 * what went wrong, if anything.
 */
async function connect(providerId, dir) {
  await load();
  if (!T.providers.length) await loadProviders();
  const p = T.providers.find((x) => x.id === providerId && ["linear", "jira", "github", "gitlab"].includes(x.id));
  T.error = null;
  if (!p || p.redirectUri !== `http://127.0.0.1:${OAUTH_PORT}${p.redirectPath}` || !p.redirectPath.startsWith("/")) {
    T.error = NOT_SET_UP;
    changed();
    return;
  }
  T.connecting = p.id;
  T.cancelled = false;
  changed();
  try {
    const made = await signIn(p);
    if (dir) for (const id of made) await setShown(dir, id, true);
  } catch (e) {
    // The operator's own Cancel is not a failure to report.
    if (!T.cancelled) T.error = e?.message || UNAVAILABLE;
  } finally {
    T.connecting = null;
    changed();
  }
}

/** Stops the sign-in waiting on the browser. */
async function cancelConnect() {
  T.cancelled = true;
  await cs.oauth.cancel().catch(() => undefined);
}

async function signIn(p) {
  const name = p.name;
  const pkce = pkcePair();
  const state = base64url(randomBytes(24));
  let query;
  try {
    query = await cs.oauth.signIn({
      authorizeUrl: authorizePage(p, state, pkce.challenge),
      callbackPath: p.redirectPath,
      state,
      pages: {
        done: { title: `${name} is connected`, eyebrow: "Connected", heading: `${name} is connected`, body: "You can return to CommandSlate — this tab can be closed." },
        failed: { title: "Sign-in problem", eyebrow: "Not connected", heading: `Couldn’t connect ${name}`, body: "Return to CommandSlate and try again." },
      },
    });
  } catch (e) {
    fail("signIn", e?.message === "cancelled" ? `Connecting ${name} was cancelled.` : (e?.message ?? UNAVAILABLE));
  }
  const tokens = await apiTokens(p.id, "token", { code: query.code, codeVerifier: pkce.verifier, redirectUri: p.redirectUri });
  let who;
  try {
    who = await PROVIDERS[p.id].account(tokens.access);
  } catch {
    fail("unavailable", UNAVAILABLE);
  }
  if (who.sites && who.sites.length === 0) fail("signIn", `That ${name} sign-in doesn’t open any sites. Connect again and allow at least one site.`);
  try {
    return await addConnections(p.id, who, tokens);
  } catch (e) {
    fail("failed", `The sign-in could not be saved (${e?.message ?? e}).`);
  }
}

/** The connections one sign-in makes, replacing that sign-in's. A site it no longer opens stays, with no access. */
async function addConnections(provider, who, tokens) {
  const tokenId = `${provider}:${who.id}`;
  const now = new Date().toISOString();
  const since = (external) => connectionById(`${provider}:${external}`)?.connectedAt ?? now;
  const made = who.sites
    ? who.sites.map((site) => {
        const external = `${who.id}/${site.id}`;
        return { provider, externalId: external, label: site.name, connectedAt: since(external), account: tokenId, accountLabel: who.name, noAccess: false };
      })
    : [{ provider, externalId: who.id, label: who.name, connectedAt: since(who.id), account: null, accountLabel: null, noAccess: false }];
  const madeIds = made.map(connectionId);
  const lost = T.connections.filter((c) => tokenIdOf(c) === tokenId && !madeIds.includes(connectionId(c))).map((c) => ({ ...c, noAccess: true }));
  await storeTokens(tokenId, tokens);
  await cs.secrets.delete(flagKey(tokenId));
  const next = [...T.connections.filter((c) => tokenIdOf(c) !== tokenId), ...made, ...lost].sort((a, b) => Date.parse(a.connectedAt) - Date.parse(b.connectedAt));
  await saveConnections(next);
  T.connections = next;
  for (const c of made) {
    T.statuses.set(connectionId(c), "connected");
    T.unavailable.delete(connectionId(c));
  }
  for (const c of lost) T.statuses.set(connectionId(c), "noAccess");
  return madeIds;
}

/** Forgets a sign-in, every site of it, in every workspace, and revokes it at the provider where that can be done. */
async function disconnect(id) {
  await load();
  const c = connectionById(id);
  const provider = c?.provider ?? null;
  const tokenId = c ? tokenIdOf(c) : id;
  const tokens = await storedTokens(tokenId).catch(() => null);
  await cs.secrets.delete(tokensKey(tokenId)).catch(() => undefined);
  await cs.secrets.delete(flagKey(tokenId)).catch(() => undefined);
  const gone = T.connections.filter((x) => tokenIdOf(x) === tokenId || connectionId(x) === id).map(connectionId);
  T.connections = T.connections.filter((x) => !gone.includes(connectionId(x)));
  for (const g of gone) {
    T.statuses.delete(g);
    T.unavailable.delete(g);
    T.notInstalled.delete(g);
  }
  await saveConnections(T.connections).catch(() => undefined);
  // Jira has no revocation endpoint.
  const known = provider ? T.providers.find((p) => p.id === provider) : null;
  const revocable = !known || known.revocable;
  await dropCached(gone).catch(() => undefined);
  changed();
  if (!tokens || !provider || !revocable) return;
  // The tokens are already gone from this device; one the provider still holds lapses on its own.
  if (tokens.refresh) await apiRevoke(provider, tokens.refresh, "refresh_token").catch(() => undefined);
  await apiRevoke(provider, tokens.access, "access_token").catch(() => undefined);
}

// ---- what the page reads

/** The providers and every connection with its status, and whether [dir] shows it. Never a token. */
async function trackersOf(dir) {
  await load();
  const shown = dir ? await selected(dir) : null;
  return {
    providers: T.providers.map((p) => ({ id: p.id, name: p.name, revocable: p.revocable, installUrl: p.installUrl })),
    connections: T.connections.map((c) => {
      const id = connectionId(c);
      const one = { id, provider: c.provider, label: c.label, status: T.statuses.get(id) ?? "needsReconnect", accountLabel: c.accountLabel, connectedAt: c.connectedAt };
      if (shown) one.shown = shown.has(id);
      if (T.unavailable.has(id)) one.unavailable = true;
      if (T.notInstalled.has(id)) one.notInstalled = true;
      return one;
    }),
    providersFailed: T.providersFailed,
    connecting: T.connecting,
    error: T.error,
  };
}

/**
 * One pass: every connection [dir] or another space shows and that is signed in is read, each once,
 * and what was read goes into the cache, so every space's count stays current. A connection that
 * fails keeps its cached issues.
 */
function refreshIssues(dir) {
  return serial("reading", async () => {
    await loadProviders();
    const spaces = await cs.workspace.list().catch(() => []);
    const shown = new Set();
    for (const d of new Set([dir, ...spaces.map((s) => s.dir)])) for (const id of await selected(d).catch(() => new Set())) shown.add(id);
    const read = {};
    for (const id of [...shown].filter((x) => T.statuses.get(x) === "connected")) {
      try {
        const [issues, installed] = await withToken(id, async (c, token) => {
          const list = await PROVIDERS[c.provider].assigned(token, id);
          // An empty GitHub list may only mean the app is installed nowhere.
          const has = c.provider === "github" && list.length === 0 ? await GitHub.hasInstallations(token).catch(() => null) : true;
          return [list, has];
        });
        T.unavailable.delete(id);
        if (installed === true) T.notInstalled.delete(id);
        else if (installed === false) T.notInstalled.add(id);
        read[id] = issues.map((i) => cachedRow(issueJson(i)));
      } catch (e) {
        if (kindOf(e) === "unavailable") T.unavailable.add(id);
        else T.unavailable.delete(id);
      }
    }
    if (Object.keys(read).length) await writeCache(read);
  });
}

/** The cached issues of the connections [dir] shows, newest first, each with the thread working it; with [refresh] the trackers are read first. */
async function issuesOf(dir, refresh) {
  await load();
  if (refresh) await refreshIssues(dir);
  const shown = await selected(dir);
  const { issues: cached, fetchedAt } = await readCache();
  const links = await linkRecords(dir);
  let capped = false;
  const issues = [];
  for (const [id, list] of Object.entries(cached)) {
    if (!shown.has(id) || !Array.isArray(list)) continue;
    capped ||= list.length >= LIST_CAP;
    for (const row of list.filter(isIssue)) {
      const one = { ...row };
      const linked = links.find((l) => l.provider === one.provider && l.issueId === one.id && typeof l.threadId === "string");
      if (linked) one.threadId = linked.threadId;
      if (!one.connectionId) one.connectionId = id;
      issues.push(one);
    }
  }
  issues.sort((a, b) => Date.parse(parseTime(b.updatedAt)) - Date.parse(parseTime(a.updatedAt)));
  return { issues, links, fetchedAt, capped };
}

/** What the list does not carry of [issue]. */
function detailOf(issue) {
  if (!issue?.connectionId || typeof issue.id !== "string") return Promise.reject(refusal("unavailable"));
  return withToken(issue.connectionId, (c, token) => PROVIDERS[c.provider].detail(token, issue.id, issue.description ?? null));
}

/** GitHub and GitLab: an issue is Open or Closed, with no priority and no earlier comment pages. */
const isOpenClosed = (provider) => provider === "github" || provider === "gitlab";

/** The comments of [issue] before [cursor], a detail's `olderComments`. A GitHub or GitLab detail holds its latest ten and no earlier page. */
function olderCommentsOf(issue, cursor) {
  if (!issue?.connectionId || typeof issue.id !== "string") return Promise.reject(refusal("unavailable"));
  return withToken(issue.connectionId, (c, token) => (isOpenClosed(c.provider) ? { comments: [], older: null } : PROVIDERS[c.provider].olderComments(token, issue.id, cursor)));
}

// ---- writes

/** [teamId]'s statuses on [id] (a GitHub repo or GitLab project is Open and Closed). */
const statesOf = (id, teamId) => withToken(id, (c, token) => (isOpenClosed(c.provider) ? PROVIDERS[c.provider].states() : PROVIDERS[c.provider].states(token, teamId)));

/** Where [issue] can move now. Any team state on Linear, by position; the workflow's transitions on Jira. */
function moveTargetsOf(issue) {
  if (!issue?.connectionId || typeof issue.id !== "string") return Promise.reject(refusal("unavailable"));
  const team = issue.teamId ?? "";
  return withToken(issue.connectionId, (c, token) => {
    if (c.provider === "linear") return team ? Linear.states(token, team) : [];
    if (c.provider === "jira") return Jira.moveTargets(token, issue.id);
    return PROVIDERS[c.provider].states();
  });
}

/** Moves issue [issueId] on [id] to [stateId]. */
const moveTo = (id, issueId, stateId) => withToken(id, (c, token) => PROVIDERS[c.provider].moveTo(token, issueId, stateId));

/** [issue] as a move to [state] leaves it. */
const withState = (issue, state) => ({ ...issue, stateId: state.id, stateName: state.name, stateType: state.type ?? "", stateColor: state.color ?? null, updatedAt: new Date().toISOString() });

/** [issue]'s row in the cache, when it is listed there. */
function replaceCached(id, issue) {
  return mergeCache((issues) => {
    const list = Array.isArray(issues[id]) ? [...issues[id]] : null;
    const at = list ? list.findIndex((one) => one?.id === issue.id) : -1;
    if (at < 0) return;
    list[at] = cachedRow(issue);
    issues[id] = list;
  }, new Date().toISOString());
}

/** Moves [issue] to [state] and puts the moved row in the cached list, which it answers with. */
async function moveIssue(issue, state) {
  if (!issue?.connectionId) throw refusal("unavailable");
  await moveTo(issue.connectionId, issue.id, state.id);
  const moved = withState(issue, state);
  await replaceCached(issue.connectionId, moved);
  return moved;
}

/** Posts [markdown] on [issue]: "failed" when nothing was posted, "uncertain" when it may have been. */
function commentOn(issue, markdown) {
  if (!issue?.connectionId) return Promise.reject(new TrackerError("failed"));
  return writeWithToken(issue.connectionId, (c, token) => PROVIDERS[c.provider].addComment(token, issue.id, markdown));
}

/** [key] on [id] as the tracker has it now, or null when there is no such issue. */
const issueByKey = (id, key) => withToken(id, (c, token) => PROVIDERS[c.provider].issue(token, key, id));

/** The teams of [id], by name. */
const teamsOf = (id) => withToken(id, (c, token) => (c.provider === "jira" ? Jira.teams(token, id) : PROVIDERS[c.provider].teams(token)));

/** The labels a ticket in [teamId] may take. */
const labelsOf = (id, teamId) => withToken(id, (c, token) => PROVIDERS[c.provider].labels(token, teamId));

/** The connections [dir] shows that are signed in, oldest first. */
async function ticketReady(dir) {
  await load();
  const shown = await selected(dir);
  return T.connections
    .filter((c) => shown.has(connectionId(c)) && (T.statuses.get(connectionId(c)) ?? "connected") === "connected" && !c.noAccess)
    .sort((a, b) => Date.parse(a.connectedAt) - Date.parse(b.connectedAt));
}

async function findLostCreate(c, token, asked, sentAt) {
  const since = new Date(sentAt - LOST_CREATE_MINUTES * 60000);
  const id = connectionId(c);
  try {
    const found =
      c.provider === "jira"
        ? await Jira.createdSince(token, asked.teamId, asked.title, Math.floor((Date.now() - since.getTime()) / 60000) + 1, id)
        : await PROVIDERS[c.provider].createdSince(token, asked.teamId, asked.title, since.toISOString(), id);
    return found[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Files [asked] through [id], assigned to the operator, and puts it in the
 * cached list. A refused token is refreshed once (nothing was made). A
 * create whose answer was lost is looked for by team and title; with none
 * found it is "uncertain", never a plain failure. Throws "reconnect",
 * "failed" or "uncertain".
 */
async function createIssue(id, asked) {
  await load();
  const c = connectionById(id);
  if (!c) fail("reconnect");
  const token = await accessToken(c, false).catch(() => fail("failed"));
  if (!token) fail("reconnect");
  const sentAt = Date.now();
  let used = token;
  const once = (t) => PROVIDERS[c.provider].create(t, asked, id).then((issue) => ({ issue }), (e) => ({ error: kindOf(e) }));
  let made = await once(token);
  if (made.error === "unauthorized") {
    used = await accessToken(c, true).catch(() => fail("failed"));
    if (!used) fail("reconnect");
    made = await once(used);
    if (made.error === "unauthorized") fail((await siteRefused(c, used)) === "reconnect" ? "reconnect" : "failed");
  }
  let created = made.issue;
  if (!created) {
    if (made.error !== "uncertain") fail("failed");
    created = (await findLostCreate(c, used, asked, sentAt)) ?? fail("uncertain");
  }
  const json = issueJson(created);
  await mergeCache((issues) => {
    const list = (Array.isArray(issues[id]) ? issues[id] : []).filter((one) => one?.id !== created.id);
    issues[id] = [cachedRow(json), ...list];
  }, new Date().toISOString());
  return json;
}

/** Where to look for a ticket filed in [teamId] when its create may have gone through. */
async function homeOf(id, teamId) {
  const provider = id.split(":")[0];
  if (provider === "github") {
    const at = teamId ? teamId.indexOf("/") : -1;
    return at > 0 ? `https://github.com/${teamId.slice(0, at)}/${teamId.slice(at + 1)}/issues` : "https://github.com/issues/created";
  }
  if (provider === "gitlab") return teamId ? `https://gitlab.com/${teamId}/-/issues` : "https://gitlab.com/dashboard/issues";
  const { issues } = await readCache();
  const url = (Array.isArray(issues[id]) ? issues[id][0]?.url : null) ?? "";
  // `https://site.atlassian.net/browse/ENG-1` → its site; `https://linear.app/org/issue/…` → its organisation.
  const [scheme, empty, host, first] = url.split("/");
  if (scheme && empty === "" && host) return provider === "jira" ? `${scheme}//${host}/` : `${scheme}//${host}/${first ?? ""}`;
  return provider === "jira" ? "https://home.atlassian.com/" : "https://linear.app/";
}

// ---- the team a new issue goes to first

/** The team a new [provider] issue from [dir] goes to first, when one was remembered for one of its [repos]. */
async function lastTeamFor(dir, provider, repos) {
  const map = (await cs.storage.get(wsKey(dir, "teamRepos"))) ?? {};
  const wanted = new Set(repos.map((r) => r.toLowerCase()));
  for (const [key, value] of Object.entries(map).reverse()) {
    if (!key.startsWith(`${provider}:`) || !Array.isArray(value)) continue;
    const team = key.slice(provider.length + 1);
    if (team && value.some((r) => typeof r === "string" && wanted.has(r.toLowerCase()))) return team;
  }
  return null;
}

/** [teamId] moves to the end, with [repo]. */
function rememberTeamFor(dir, provider, teamId, repo) {
  return serial(wsKey(dir, "teamRepos"), async () => {
    const map = { ...((await cs.storage.get(wsKey(dir, "teamRepos"))) ?? {}) };
    const key = `${provider}:${teamId}`;
    const repos = Array.isArray(map[key]) ? map[key] : [];
    delete map[key];
    if (!repos.some((r) => typeof r === "string" && r.toLowerCase() === repo.toLowerCase())) repos.push(repo);
    map[key] = repos;
    await cs.storage.set(wsKey(dir, "teamRepos"), map);
  });
}
