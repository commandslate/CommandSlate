// Shared by every script of the Issues mod: one tracker call with the
// operator's own token, the errors a call ends in, an issue as the cache
// keeps it, and the bits of crypto a sign-in needs. The mod's scripts run
// in one sandboxed frame in manifest order, so what is declared here at the
// top level is seen by those after it. Never log a token, a request or an
// answer's text.
"use strict";

/** Most open issues read per connection; a list this long may be missing some. */
const LIST_CAP = 100;
/** How many comments a detail shows before "older" is asked for. */
const COMMENT_PAGE = 10;
/** How long one tracker call may take. */
const CALL_MS = 20000;

/**
 * Why a call came to nothing. Reads end in "unauthorized" (refresh once,
 * then reconnect), "unavailable" or "notFound"; writes in "unauthorized",
 * "failed" (nothing was done) or "uncertain" (it may have landed); the
 * CommandSlate API adds "reconnect", "notConfigured" and "rateLimited".
 */
class TrackerError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind;
  }
}

const fail = (kind, message) => {
  throw new TrackerError(kind, message);
};

const kindOf = (e) => (e instanceof TrackerError ? e.kind : "unavailable");

/** A read's error as a write's: a refused token stays one, anything else made nothing. */
const asWriteError = (e) => {
  const kind = kindOf(e);
  return new TrackerError(kind === "unauthorized" || kind === "reconnect" ? kind : kind === "uncertain" ? "uncertain" : "failed", e && e.message);
};

/** [base] with [query] appended, each value encoded. */
function withQuery(base, query) {
  const pairs = Object.entries(query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return pairs.length === 0 ? base : `${base}${base.includes("?") ? "&" : "?"}${pairs.join("&")}`;
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new TrackerError("unavailable", "timed out")), ms));
}

/**
 * Sends one request as the bearer of [token]. Any status comes back as an
 * answer ({status, json, hasNext}); only a call that did not complete
 * throws, as unavailable.
 */
async function send(method, url, token, headers, body) {
  const all = { ...(headers || {}) };
  if (token) all.Authorization = `Bearer ${token}`;
  if (body !== undefined) all["Content-Type"] = "application/json";
  let answer;
  try {
    answer = await Promise.race([cs.http.fetch(url, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) }), timeout(CALL_MS)]);
  } catch {
    fail("unavailable");
  }
  let json = null;
  try {
    json = answer.body ? JSON.parse(answer.body) : null;
  } catch {
    json = null;
  }
  const link = answer.headers?.link || answer.headers?.Link || "";
  return { status: answer.status, json, hasNext: link.includes('rel="next"'), link };
}

/** A REST answer as its JSON: 401 a refused token, 404 its own answer, anything else outside 2xx unavailable. */
function rest(answer) {
  if (answer.status === 401) fail("unauthorized");
  if (answer.status === 404) fail("notFound");
  if (answer.status < 200 || answer.status > 299) fail("unavailable");
  return answer;
}

/**
 * A write's answer: 401 refused, another 4xx refused the request (nothing
 * made), anything else outside 2xx may have made it. A call that did not
 * complete may have landed too.
 */
async function sentAnswer(sending) {
  let answer;
  try {
    answer = await sending;
  } catch (e) {
    if (kindOf(e) === "unauthorized") throw e;
    fail("uncertain");
  }
  if (answer.status >= 200 && answer.status <= 299) return answer.json;
  if (answer.status === 401) fail("unauthorized");
  if (answer.status >= 400 && answer.status <= 499) fail("failed");
  fail("uncertain");
}

// ---- issues

/** A tracker's timestamp as ISO 8601 in UTC, or null. Jira writes `+0000` offsets, with no colon. */
function parseTime(raw) {
  if (typeof raw !== "string") return null;
  const fixed = raw.replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
  const at = Date.parse(fixed);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

const str = (v) => (typeof v === "string" ? v : null);

/** An issue in the shape the cache keeps, key for key. */
function issueJson(i) {
  const out = {
    provider: i.provider,
    connectionId: i.connectionId,
    id: i.id,
    key: i.key,
    title: i.title,
    url: i.url,
    updatedAt: i.updatedAt,
    description: i.description ?? null,
    stateName: i.stateName ?? null,
    stateType: i.stateType ?? null,
    stateColor: i.stateColor ?? null,
    teamKey: i.teamKey ?? null,
    teamName: i.teamName ?? null,
    priority: i.priority ?? 0,
    labels: i.labels ?? [],
    labelColors: i.labelColors ?? {},
    workspace: i.workspace ?? null,
    workspaceId: i.workspaceId ?? null,
    teamId: i.teamId ?? null,
    stateId: i.stateId ?? null,
  };
  if (i.blockedBy && i.blockedBy.length) out.blockedBy = i.blockedBy;
  return out;
}

/** What a cached or page-sent issue must carry to be one. */
function isIssue(v) {
  return Boolean(v) && ["provider", "id", "key", "title", "url"].every((k) => typeof v[k] === "string") && parseTime(v.updatedAt) !== null;
}

/** The state in [states] called [name], ignoring case and outer spaces. */
function stateNamed(states, name) {
  const wanted = String(name).trim().toLowerCase();
  return states.find((s) => s.name.trim().toLowerCase() === wanted) || null;
}

/** Every name in [perTeam], in the order first seen, once each whatever its case. */
function unionOfStateNames(perTeam) {
  const seen = new Set();
  const out = [];
  for (const s of perTeam.flat()) {
    const name = s.name.trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      out.push(name);
    }
  }
  return out;
}

/** `owner/repo#123` as [owner, repo, number], or null. */
function githubKey(raw) {
  const m = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)#(\d+)$/.exec(String(raw).trim());
  if (!m || m[2] === "." || m[2] === ".." || !(Number(m[3]) > 0)) return null;
  return [m[1], m[2], Number(m[3])];
}

/** `group/sub/project#123` (two or more path segments) as [path, iid], or null. */
function gitlabKey(raw) {
  const m = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.][A-Za-z0-9_.-]*)+)#(\d+)$/.exec(String(raw ?? "").trim());
  if (!m || m[1].split("/").some((s) => s === "." || s === "..") || !(Number(m[2]) > 0)) return null;
  return [m[1], Number(m[2])];
}

/** Whether [raw] is a path key (`owner/repo#1`, `group/sub/project#1`), which GitHub or GitLab may hold. */
const isPathKey = (raw) => githubKey(raw) !== null || gitlabKey(raw) !== null;

/** The keys [text] names on `Blocked by` lines; a GitHub `#12` is read in [repo] (`owner/repo`). */
function blockedByLines(text, repo) {
  const out = [];
  const line = /^[ \t]*Blocked by[ \t]+([A-Za-z0-9._/-]*#\d+|[A-Z][A-Z0-9_]*-\d+)[ \t]*$/gim;
  for (const m of String(text || "").matchAll(line)) {
    let key = m[1];
    if (key.startsWith("#") && repo) key = `${repo}${key}`;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** Comments as a detail sends them. */
const commentsJson = (comments) => comments.map((c) => ({ author: c.author, body: c.body, at: c.at }));

const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at);

// ---- crypto for a sign-in

/** SHA-256 of [bytes] (a Uint8Array); the frame has no origin, so crypto.subtle may be missing. */
function sha256(bytes) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
    0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = bytes.length;
  const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, length * 8);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    H[0] += a;
    H[1] += b;
    H[2] += c;
    H[3] += d;
    H[4] += e;
    H[5] += f;
    H[6] += g;
    H[7] += h;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  H.forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

function base64url(bytes) {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomBytes(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** A PKCE verifier and its S256 challenge. */
function pkcePair() {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(sha256(new TextEncoder().encode(verifier))) };
}

/** How long one job of a `serial` queue may hold it. */
const SERIAL_MS = 2 * 60 * 1000;

/** [promise], or unavailable ("timed out") once [ms] have passed without it settling. */
function within(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TrackerError("unavailable", "timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * One job at a time per key, the next waiting for the last. A job that has not
 * settled after [ms] fails as timed out and the queue moves on: a call the host
 * never answered can hold up one job, never every one after it.
 */
const queues = new Map();
function serial(key, work, ms = SERIAL_MS) {
  const last = queues.get(key) || Promise.resolve();
  const run = () => within(Promise.resolve().then(work), ms);
  const next = last.then(run, run);
  queues.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}
