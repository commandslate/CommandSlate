// Website changelog tool. Checks the release-note drafts under
// tool/release_notes/ and inserts the missing ones, already published and
// carrying their real release dates, into the release-notes table that
// https://commandslate.ai/changelog/ reads.
//
// The website has no changelog files. Entries are rows in the auth service's
// D1 database (repo command-slate-auth, table releaseNote), and this tool
// writes them with wrangler, the Cloudflare CLI, using whatever account the
// operator is signed in to. It never reads a credential, a .env or a secret.
//
//   node tool/release_notes.mjs                   dry run (the default): check
//                                                 the drafts, read what is live,
//                                                 print the exact SQL, write
//                                                 nothing
//   node tool/release_notes.mjs --write           back up the table, show the
//                                                 SQL, ask for a typed
//                                                 confirmation, then INSERT the
//                                                 entries that are missing
//   node tool/release_notes.mjs --amend           the same ceremony, but UPDATE
//                                                 the title and body of entries
//                                                 whose row already exists and
//                                                 differs from its draft
//   node tool/release_notes.mjs check             validate the drafts only
//
//   options   --no-db              dry run without touching wrangler at all
//             --notes <dir>        drafts directory (default tool/release_notes)
//             --auth-repo <dir>    the command-slate-auth checkout wrangler
//                                  runs in (default: the sibling folder)
//             --backup-dir <dir>   where the pre-write export goes (default:
//                                  <home>/commandslate-release-notes-backups)
//             versions...          only these drafts (v0.26.0 or 0.26.0)
//
// TWO SEPARATE INTENTIONS, TWO SEPARATE FLAGS, AND TWO SEPARATE GUARDS.
// `--write` only ever INSERTs rows that are missing; `--amend` only ever
// UPDATEs the title and body of rows that already exist. Neither implies the
// other. The insert guard is unchanged and still refuses the word UPDATE
// outright; the amend guard accepts nothing but the one statement shape this
// tool generates - `UPDATE releaseNote SET title, body, updatedAt WHERE
// product AND version` - so a hand-written UPDATE, one missing the version
// pin, or one touching any other column is refused before it reaches wrangler.
// DELETE, DROP, ALTER and the rest are refused on both paths, always.
//
// An amendment NEVER touches id, product, version, status, publishedAt or
// createdAt, so it cannot move an entry in the feed, change its date or
// unpublish it. A draft whose version has no row is an insert, never an
// amendment: `--amend` creates nothing.
//
// Both paths skip what is already correct, so a rerun after a partial failure
// only does what is still outstanding.
//
// No package imports on purpose, so it runs from a bare checkout with
// `node tool/release_notes.mjs` and no `npm ci`.
//
// Exit codes: 0 ok, 1 a draft failed validation or an insert was refused,
// 2 the tool could not do its job (bad arguments, wrangler missing or signed
// out, backup failed).

import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

const DATABASE = "command-slate-auth";
const WRANGLER_ENV = "production";
const TABLE = "releaseNote";
const PRODUCT = "commandslate-desktop";
const TITLE = "CommandSlate";
const CHANGELOG_URL = "https://commandslate.ai/changelog/";
const DEFAULT_NOTES_DIR = "tool/release_notes";
const AUTH_REPO_NAME = "command-slate-auth";

const MAX_VERSION = 64;
const MAX_TITLE = 200;
const MAX_BODY = 100000;

const out = (s) => process.stdout.write(s);
const outln = (s = "") => process.stdout.write(`${s}\n`);
const errln = (s = "") => process.stderr.write(`${s}\n`);

function usage() {
  errln(`usage: node tool/release_notes.mjs [check] [--write] [--amend] [--no-db]
         [--notes <dir>] [--auth-repo <dir>] [--backup-dir <dir>] [versions...]

  (no flags)  DRY RUN. Validate the drafts, read the live table, sort every
              draft into MISSING, CHANGED or IDENTICAL, print a before/after
              diff for each changed entry and the exact SQL both flags would
              run. Writes nothing.
  --write     INSERT the MISSING entries. Backs the table up first, prints the
              SQL, asks you to type a confirmation. Amends nothing.
  --amend     UPDATE the title and body of the CHANGED entries. Same ceremony.
              Inserts nothing, and never touches a date, the status or the
              feed order.
  check       Validate the drafts and stop.
  --no-db     Dry run without running wrangler (no read of the live table).

  --write and --amend are independent. Pass both only if you mean both.
`);
}

function parseOptions(args) {
  let checkOnly = false;
  let write = false;
  let amend = false;
  let noDb = false;
  const versions = [];
  let notesDir = DEFAULT_NOTES_DIR;
  let authRepo = null;
  let backupDir = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    switch (a) {
      case "check":
        checkOnly = true;
        break;
      case "--write":
        write = true;
        break;
      case "--amend":
        amend = true;
        break;
      case "--no-db":
        noDb = true;
        break;
      case "--notes":
        if (++i >= args.length) return null;
        notesDir = args[i];
        break;
      case "--auth-repo":
        if (++i >= args.length) return null;
        authRepo = args[i];
        break;
      case "--backup-dir":
        if (++i >= args.length) return null;
        backupDir = args[i];
        break;
      default:
        if (a.startsWith("-")) return null;
        versions.push(a.startsWith("v") ? a : `v${a}`);
    }
  }
  if ((write || amend) && (checkOnly || noDb)) return null;
  // True when this run is allowed to change the live table at all.
  return { checkOnly, write, amend, noDb, mutating: write || amend, versions, notesDir, authRepo, backupDir };
}

// ---------------------------------------------------------------------------
// Dates, read and printed in ISO 8601
// ---------------------------------------------------------------------------

const DATE_SHAPE =
  /^([+-]?\d{4,6})-?(\d\d)-?(\d\d)(?:[ T](\d\d)(?::?(\d\d)(?::?(\d\d)(?:[.,](\d+))?)?)?( ?[zZ]| ?([-+])(\d\d)(?::?(\d\d))?)?)?$/;

/** `DateTime.tryParse`: microseconds since the epoch, or null. No zone is local time. */
function parseDate(text) {
  const m = DATE_SHAPE.exec(text);
  if (m == null) return null;
  const int = (s) => (s == null ? 0 : parseInt(s, 10));
  const fraction = (m[7] ?? "").substring(0, 6).padEnd(6, "0");
  const millis = parseInt(fraction.substring(0, 3), 10);
  const micros = parseInt(fraction.substring(3), 10);
  const [y, mo, d, h, mi, s] = [int(m[1]), int(m[2]) - 1, int(m[3]), int(m[4]), int(m[5]), int(m[6])];
  let ms;
  if (m[8] == null) {
    const local = new Date(2000, 0, 1);
    local.setFullYear(y, mo, d);
    local.setHours(h, mi, s, millis);
    ms = local.getTime();
  } else {
    const utc = new Date(0);
    utc.setUTCFullYear(y, mo, d);
    utc.setUTCHours(h, mi, s, millis);
    ms = utc.getTime();
    if (m[9] != null) {
      const offset = (int(m[10]) * 60 + int(m[11])) * 60000;
      ms += m[9] === "-" ? offset : -offset;
    }
  }
  if (Number.isNaN(ms)) return null;
  return BigInt(ms) * 1000n + BigInt(micros);
}

/** `DateTime.now()`, to the microsecond. */
const nowMicros = () => BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000));

/** `toUtc().toIso8601String()`. */
function isoUtc(micros) {
  const ms = Number(micros / 1000n);
  const rest = Number(micros % 1000n);
  const iso = new Date(ms).toISOString();
  return rest === 0 ? iso : `${iso.slice(0, -1)}${String(rest).padStart(3, "0")}Z`;
}

// ---------------------------------------------------------------------------
// Drafts on disk
// ---------------------------------------------------------------------------

/** The release moment in whole seconds: publishedAt, what the page sorts and dates by. */
const epochSeconds = (d) => Number(d.released / 1000000n);

/** Oldest first by numeric version. */
function compareDrafts(a, b) {
  const parts = (v) =>
    v
      .substring(1)
      .split(".")
      .map((s) => (/^[+-]?\d+$/.test(s.trim()) ? parseInt(s, 10) : 0));
  const pa = parts(a.version);
  const pb = parts(b.version);
  for (let i = 0; i < 3; i++) {
    const d = pa[i] - pb[i];
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const VERSION_SHAPE = /^v\d+\.\d+\.\d+$/;

/** Reads every `vX.Y.Z.md` under [dir], oldest first. Null, having said why, when the directory is missing or a file has bad frontmatter. */
function loadDrafts(dir, only) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    errln(`No drafts directory at ${dir}.`);
    return null;
  }
  const drafts = [];
  let ok = true;
  const files = readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((p) => p.endsWith(".md") && statSync(p).isFile())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const f of files) {
    const name = basename(f);
    const stem = name.substring(0, name.length - 3);
    if (!VERSION_SHAPE.test(stem)) continue;
    if (only.length > 0 && !only.includes(stem)) continue;
    const draft = parseDraft(f);
    if (draft == null) {
      ok = false;
      continue;
    }
    if (draft.version !== stem) {
      errln(`${name}: frontmatter version ${draft.version} does not match the file name.`);
      ok = false;
      continue;
    }
    drafts.push(draft);
  }
  if (!ok) return null;
  for (const want of only) {
    if (!drafts.some((d) => d.version === want)) {
      errln(`No draft file for ${want} under ${dir}.`);
      return null;
    }
  }
  // Versions are unique by file name, so no two compare equal.
  drafts.sort(compareDrafts);
  return drafts;
}

function parseDraft(f) {
  const text = readFileSync(f, "utf8").replaceAll("\r\n", "\n");
  const name = basename(f);
  if (!text.startsWith("---\n")) {
    errln(`${name}: missing frontmatter (file must start with ---).`);
    return null;
  }
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) {
    errln(`${name}: frontmatter is not closed.`);
    return null;
  }
  const fields = {};
  for (const line of text.substring(4, end).split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) {
      errln(`${name}: bad frontmatter line "${line}".`);
      return null;
    }
    fields[line.substring(0, colon).trim()] = line.substring(colon + 1).trim();
  }
  const { version, title, released } = fields;
  if (version == null || title == null || released == null) {
    errln(`${name}: frontmatter needs version, title and released.`);
    return null;
  }
  const when = parseDate(released);
  if (when == null || !released.includes("T")) {
    errln(`${name}: released must be a full timestamp with a zone, e.g. 2026-09-04T10:42:16+01:00 (the git tag time).`);
    return null;
  }
  return { file: f, name, version, title, released: when, body: text.substring(end + 5).trim() };
}

// ---------------------------------------------------------------------------
// Validation - the site's renderer, read and mirrored
// ---------------------------------------------------------------------------
//
// The website renders a body with a deliberately small hand-written markdown
// renderer: it escapes everything first, then applies a fixed subset. Anything
// outside the subset shows up as literal text on the public page, so the
// subset is enforced here:
//
//   - `### ` headings (any `#` level renders, two levels down; entries use ###)
//   - `- ` bullets and `1. ` items, one line each, flush left, no nesting
//   - paragraphs separated by a blank line; a newline INSIDE a paragraph
//     renders as a line break, so hard-wrapped prose is refused
//   - **bold**, *italic*, `code`, [text](https://...) links
//   - one image per entry, `![alt](https://commandslate.ai/release-media/x.png)`
//     on its own line - the renderer only emits an <img> for that one host, and
//     the file must be committed to the website repo and DEPLOYED first
//
// Tables, blockquotes, raw HTML, horizontal rules, nested lists and
// reference links are not rendered and are refused.

const problem = (line, message) => ({ line, message, toString: () => (line > 0 ? `line ${line}: ${message}` : message) });

const BULLET = /^\s{0,3}[-*+]\s+\S/;
const ORDERED = /^\s{0,3}\d{1,9}[.)]\s+\S/;
const HEADING = /^(#{1,6})\s+\S/;
const FENCE = /^\s{0,3}(```|~~~)/;
const RAW_HTML = /<[A-Za-z/][^>]*>/;
const IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)\)/;
const IMAGE_PREFIX = "https://commandslate.ai/release-media/";
const REFERENCE_LINK = /\]\[[^\]]*\]/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const WORD = /[A-Za-z']+/g;
const AMERICAN_FORMS = new Set([
  "color", "colors", "colored", "behavior", "behaviors", "organize",
  "organized", "organizes", "recognize", "recognized", "recognizes",
  "initialize", "initialized", "initializes", "customize", "customized",
  "minimize", "minimized", "optimize", "optimized", "analyze", "analyzed",
  "gray", "favorite", "favorites", "canceled", "labeled", "center",
  "centered", "favor", "honor",
]);

function validate(d) {
  const problems = [];
  const add = (line, m) => problems.push(problem(line, m));

  if (!VERSION_SHAPE.test(d.version)) add(0, "version must look like v0.26.0 (leading v, three numbers)");
  if (d.version.length > MAX_VERSION) add(0, `version is over ${MAX_VERSION} characters`);
  if (d.title === "") add(0, "title is empty");
  if (d.title.length > MAX_TITLE) add(0, `title is over ${MAX_TITLE} characters`);
  if (d.title !== TITLE) add(0, `title should be "${TITLE}" - every live entry uses it`);
  if (d.body === "") add(0, "body is empty");
  if (d.body.length > MAX_BODY) add(0, `body is over ${MAX_BODY} characters`);

  const lines = d.body.split("\n");
  let inFence = false;
  let paragraphOpen = false;
  let sawSection = false;
  let images = 0;
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const line = lines[i];
    if (line.includes("—") || line.includes("–")) add(n, "em or en dash - use a hyphen");
    if (line.includes("\t")) add(n, "tab character");
    if (FENCE.test(line)) {
      inFence = !inFence;
      paragraphOpen = false;
      continue;
    }
    if (inFence) continue;
    if (line.trim() === "") {
      paragraphOpen = false;
      continue;
    }
    const prose = line.replace(/`[^`]*`/g, "");
    if (RAW_HTML.test(prose)) add(n, "raw HTML is not rendered");

    // One image per entry, on its own line, https on the site's own host - the
    // renderer's allowlist emits an <img> for nothing else, and anything it
    // refuses shows up as literal ![alt](url) text on the public page.
    const image = IMAGE.exec(line);
    if (image != null) {
      images++;
      if (images > 1) add(n, "more than one image - an entry gets at most one");
      if (line.trim() !== image[0]) add(n, "the image must be alone on its line");
      if (image[1].trim() === "") add(n, "the image needs alt text saying what it shows");
      if (!image[2].startsWith(IMAGE_PREFIX)) {
        add(n, `an image url must start with ${IMAGE_PREFIX} - the renderer refuses any other host and prints the markdown as text`);
      }
      paragraphOpen = false;
      continue;
    }
    if (prose.includes("![")) add(n, "malformed image - use ![alt](url)");
    if (REFERENCE_LINK.test(prose)) add(n, "reference-style link is not rendered");
    if (line.trimStart().startsWith(">")) add(n, "blockquotes are not rendered");
    if (line.trimStart().startsWith("|")) add(n, "tables are not rendered");
    if (RULE.test(line)) add(n, "horizontal rules are not rendered");
    for (const m of prose.matchAll(WORD)) {
      if (AMERICAN_FORMS.has(m[0].toLowerCase())) add(n, `American spelling "${m[0]}" - use British spelling`);
    }

    const heading = HEADING.exec(line);
    if (heading != null) {
      if (heading[1].length !== 3) add(n, "use ### for section headings");
      sawSection = true;
      paragraphOpen = false;
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      if (line.startsWith(" ")) add(n, "nested lists are not rendered - keep bullets flush left");
      paragraphOpen = false;
      continue;
    }
    if (line.startsWith(" ")) {
      add(n, "indented continuation line - a bullet must be one line");
      continue;
    }
    if (paragraphOpen) {
      add(n, "hard-wrapped paragraph - the site renders the newline as a line break; keep each paragraph on one line");
    }
    paragraphOpen = true;
  }
  if (inFence) add(lines.length, "unclosed code fence");
  if (!sawSection && lines.length > 3) add(0, "no ### section heading (New / Improved / Fixed)");
  return problems;
}

/** Validates every draft, printing a line per file. Returns the failure count. */
function validateAll(drafts) {
  let failures = 0;
  for (const d of drafts) {
    const problems = validate(d);
    if (problems.length === 0) {
      outln(`ok    ${d.name.padEnd(12)} ${String(d.body.length).padStart(5)} chars  released ${isoUtc(d.released)}`);
    } else {
      failures++;
      outln(`FAIL  ${d.name}`);
      for (const p of problems) outln(`        ${p}`);
    }
  }
  const seconds = new Map();
  for (const d of drafts) {
    const clash = seconds.get(epochSeconds(d));
    if (clash != null) {
      failures++;
      outln(`FAIL  ${d.name} shares its release second with ${clash} - the public page sorts by that moment, so they must differ`);
    }
    seconds.set(epochSeconds(d), d.name);
  }
  return failures;
}

function check(opts) {
  const drafts = loadDrafts(opts.notesDir, opts.versions);
  if (drafts == null) return 1;
  if (drafts.length === 0) {
    errln(`No drafts found under ${opts.notesDir}.`);
    return 1;
  }
  const failures = validateAll(drafts);
  outln(failures === 0 ? `\n${drafts.length} draft(s) valid.` : `\n${failures} problem(s) across ${drafts.length} draft(s).`);
  return failures === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/** A SQL string literal: single quotes doubled, carriage returns dropped. Newlines stay literal inside the quotes, which SQLite accepts. */
const sqlString = (s) => `'${s.replaceAll("\r", "").replaceAll("'", "''")}'`;

function uuidV4() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}`;
}

/**
 * One INSERT per draft. The row is written already published, with
 * publishedAt, createdAt and updatedAt all equal to the real release moment,
 * so the public page dates and orders it correctly. publishedBy and createdBy
 * are NULL: they are internal audit columns the public read never returns.
 */
function insertSql(drafts, uuid = uuidV4) {
  let sql = "";
  for (const d of drafts) {
    const t = epochSeconds(d);
    sql +=
      `INSERT INTO ${TABLE} (id, product, version, title, body, status, publishedAt, publishedBy, createdBy, createdAt, updatedAt) VALUES (` +
      `${sqlString(uuid())}, ${sqlString(PRODUCT)}, ${sqlString(d.version)}, ${sqlString(d.title)}, ${sqlString(d.body)}` +
      `, 'published', ${t}, NULL, NULL, ${t}, ${t});\n`;
  }
  return sql;
}

/**
 * One UPDATE per changed entry, and only ever the two columns an amendment
 * is allowed to move.
 *
 * WHAT IS DELIBERATELY ABSENT: `id`, `product`, `version`, `status`,
 * `publishedAt` and `createdAt`. The public feed is ordered and dated by
 * `publishedAt`, so leaving it alone is what makes an amendment invisible in
 * the ordering - a corrected entry stays exactly where it was. `status` is
 * left alone so a fix cannot unpublish a live note.
 *
 * `updatedAt` IS moved, because that is the column's whole meaning: the
 * service bumps it on every edit of its own, it is internal audit only, and
 * no public read returns it.
 *
 * The WHERE pins product AND version. Version alone would be wrong the day a
 * second product shares the table, and the pair is the table's unique index.
 */
function updateSql(amendments, now = Date.now()) {
  const stamp = Math.floor(now / 1000);
  let sql = "";
  for (const a of amendments) {
    sql +=
      `UPDATE ${TABLE} SET title = ${sqlString(a.draft.title)}, body = ${sqlString(a.draft.body)}` +
      `, updatedAt = ${stamp} WHERE product = ${sqlString(PRODUCT)} AND version = ${sqlString(a.draft.version)};\n`;
  }
  return sql;
}

/** Statements no path may ever contain, whatever else it is doing. */
const FORBIDDEN_ALWAYS = /\b(DELETE|DROP|ALTER|TRUNCATE|REPLACE|CREATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX)\b/i;

/**
 * Strips every string literal to `''` so a guard reads the STATEMENT SHAPE
 * and never the content. Without this a body containing the word "update"
 * would trip the guard, and worse, a guard could be talked out of refusing by
 * something written inside a quoted string.
 */
const shapeOf = (sql) => sql.replace(/'(?:[^']|'')*'/g, "''");

const statementsOf = (stripped) =>
  stripped
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s !== "");

/**
 * The last line of defence on the INSERT path: every statement must be an
 * INSERT into the release-notes table, and the word UPDATE is refused
 * outright, so this path cannot be talked into amending anything.
 */
function sqlIsInsertOnly(sql) {
  const stripped = shapeOf(sql);
  if (FORBIDDEN_ALWAYS.test(stripped) || /\bUPDATE\b/i.test(stripped)) {
    return "generated SQL contains a statement other than INSERT";
  }
  const statements = statementsOf(stripped);
  if (statements.length === 0) return "generated SQL is empty";
  for (const s of statements) {
    if (!s.startsWith(`INSERT INTO ${TABLE} (`)) {
      return `generated SQL contains a statement that is not an INSERT INTO ${TABLE}`;
    }
  }
  return null;
}

/**
 * The one UPDATE shape this tool is allowed to run, matched against the
 * literal-stripped statement. Anything else - a different table, a third
 * column, a missing version pin, a bare `WHERE 1=1`, a hand-written UPDATE -
 * fails to match and is refused.
 */
const AMEND_SHAPE = new RegExp(`^UPDATE ${TABLE} SET title = '', body = '', updatedAt = [0-9]+ WHERE product = '' AND version = ''$`);

/**
 * The last line of defence on the AMEND path. Deliberately NOT a loosened
 * copy of [sqlIsInsertOnly]: it accepts nothing except statements matching
 * [AMEND_SHAPE], and INSERT is refused here just as UPDATE is refused there.
 */
function sqlIsAmendOnly(sql) {
  const stripped = shapeOf(sql);
  if (FORBIDDEN_ALWAYS.test(stripped) || /\bINSERT\b/i.test(stripped)) {
    return "generated SQL contains a statement other than UPDATE";
  }
  const statements = statementsOf(stripped);
  if (statements.length === 0) return "generated SQL is empty";
  for (const s of statements) {
    if (!AMEND_SHAPE.test(s)) {
      return "generated SQL contains an UPDATE that is not the one permitted shape (SET title, body, updatedAt WHERE product AND version)";
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Comparing a draft against its live row
// ---------------------------------------------------------------------------

/** A draft whose row exists but says something different. */
const amendment = (draft, row) => ({ draft, row, titleChanged: row.title !== draft.title, bodyChanged: row.body !== draft.body });

/**
 * A readable before/after for one amendment: the body's differing lines with
 * the unchanged head and tail collapsed to a count, so a one-word fix prints
 * as one line rather than a whole entry.
 */
function diffLines(before, after) {
  const a = before.replaceAll("\r", "").split("\n");
  const b = after.replaceAll("\r", "").split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const lines = [];
  if (head > 0) lines.push(`    ... ${head} unchanged line(s)`);
  for (let i = head; i < a.length - tail; i++) lines.push(`  - ${a[i]}`);
  for (let i = head; i < b.length - tail; i++) lines.push(`  + ${b[i]}`);
  if (tail > 0) lines.push(`    ... ${tail} unchanged line(s)`);
  return lines;
}

// ---------------------------------------------------------------------------
// wrangler
// ---------------------------------------------------------------------------

const NPX = process.platform === "win32" ? "npx.cmd" : "npx";

/** Finds the command-slate-auth checkout: the given path, or the sibling of this repo (also one level further up, for a worktree under _worktrees/). */
function locateAuthRepo(given) {
  if (given != null) return existsSync(`${given}${sep}wrangler.toml`) ? given : null;
  let here = process.cwd();
  for (let i = 0; i < 3; i++) {
    const parent = dirname(here);
    const candidate = `${parent}${sep}${AUTH_REPO_NAME}`;
    if (existsSync(`${candidate}${sep}wrangler.toml`)) return candidate;
    here = parent;
  }
  return null;
}

const wranglerArgs = (rest) => ["wrangler", "d1", ...rest, DATABASE, "--remote", "--env", WRANGLER_ENV];

function runWrangler(authRepo, args) {
  const r = spawnSync(NPX, args, { cwd: authRepo, shell: process.platform === "win32", encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { exitCode: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function tail(s) {
  const lines = s.trim().split("\n");
  return lines.length <= 15 ? s.trim() : lines.slice(lines.length - 15).join("\n");
}

/** wrangler prints banners before the JSON; take from the first bracket. */
function jsonPart(s) {
  const i = s.indexOf("[");
  return i < 0 ? s : s.substring(i);
}

/**
 * Every row for our product, keyed by version. A READ ONLY of the four
 * columns the tool compares or reports on - it never selects publishedAt,
 * because nothing here is allowed to reason about, let alone move, the
 * column the public feed is ordered by.
 */
function liveRows(authRepo) {
  const r = runWrangler(
    authRepo,
    wranglerArgs(["execute", "--json", "--command", `SELECT version, status, title, body FROM ${TABLE} WHERE product = '${PRODUCT}'`]),
  );
  if (r.exitCode !== 0) {
    errln(`wrangler could not read the table (exit ${r.exitCode}).`);
    errln(tail(r.stderr));
    return null;
  }
  try {
    const results = JSON.parse(jsonPart(r.stdout))[0].results;
    const rows = new Map();
    for (const row of results) {
      if (typeof row.version !== "string" || typeof row.status !== "string") throw new TypeError("a row has no version or status");
      rows.set(row.version, { version: row.version, status: row.status, title: row.title ?? "", body: row.body ?? "" });
    }
    return rows;
  } catch (e) {
    errln(`Could not parse wrangler output: ${e}`);
    return null;
  }
}

/** Exports the table to [path]. False, having said why, on failure. */
function exportTable(authRepo, path) {
  const r = runWrangler(authRepo, wranglerArgs(["export", "--table", TABLE, "--output", path]));
  if (r.exitCode !== 0) {
    errln(`Backup export failed (exit ${r.exitCode}).`);
    errln(tail(r.stderr));
    return false;
  }
  if (!existsSync(path) || statSync(path).size === 0) {
    errln(`Backup export produced no file at ${path}.`);
    return false;
  }
  return true;
}

/** Runs a SQL file. D1 executes a file as one batch. wrangler's own remote-write confirmation is shown to the operator and answered by them. */
function executeFile(authRepo, path) {
  const r = spawnSync(NPX, wranglerArgs(["execute", "--file", path]), { cwd: authRepo, shell: process.platform === "win32", stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    errln(`wrangler execute failed (exit ${r.status ?? -1}).`);
    return false;
  }
  return true;
}

/** One line from stdin, without its line ending; null at its end. */
function readLine() {
  const bytes = [];
  const one = Buffer.alloc(1);
  for (;;) {
    let n;
    try {
      n = readSync(0, one, 0, 1, null);
    } catch (e) {
      if (e.code === "EAGAIN") continue;
      if (e.code === "EOF") break;
      throw e;
    }
    if (n === 0) break;
    if (one[0] === 0x0a) return Buffer.from(bytes).toString("utf8").replace(/\r$/, "");
    bytes.push(one[0]);
  }
  return bytes.length === 0 ? null : Buffer.from(bytes).toString("utf8");
}

// ---------------------------------------------------------------------------
// Dry run and write
// ---------------------------------------------------------------------------

function run(opts) {
  const drafts = loadDrafts(opts.notesDir, opts.versions);
  if (drafts == null) return 1;
  if (drafts.length === 0) {
    errln(`No drafts found under ${opts.notesDir}.`);
    return 1;
  }
  outln(`Drafts under ${opts.notesDir}:`);
  const failures = validateAll(drafts);
  if (failures > 0) {
    outln(`\n${failures} problem(s) - fix the drafts before anything is written.`);
    return 1;
  }

  let authRepo = null;
  let existing = new Map();
  if (!opts.noDb) {
    authRepo = locateAuthRepo(opts.authRepo);
    if (authRepo == null) {
      errln(`Could not find the ${AUTH_REPO_NAME} checkout (wrangler.toml). Pass --auth-repo <dir>, or --no-db for an offline dry run.`);
      return 2;
    }
    outln(`\nReading the live table through wrangler in ${authRepo} ...`);
    const live = liveRows(authRepo);
    if (live == null) {
      errln("Stopping: the live table could not be read, so nothing can be compared or written. Is wrangler signed in? (npx wrangler whoami)");
      return 2;
    }
    existing = live;
    const published = [...existing.values()].filter((r) => r.status === "published").length;
    outln(`Live: ${existing.size} row(s) for ${PRODUCT} (${published} published).`);
  } else {
    outln("\n--no-db: the live table was not read; every draft is treated as missing.");
  }

  // --- the three groups ------------------------------------------------------
  const missing = [];
  const changed = [];
  const identical = [];
  for (const d of drafts) {
    const row = existing.get(d.version);
    if (row == null) missing.push(d);
    else if (row.title !== d.title || row.body !== d.body) changed.push(amendment(d, row));
    else identical.push(d);
  }

  outln(`\nMISSING   ${missing.length}  (no row yet - the --write path)`);
  for (const d of missing) outln(`  ${d.version.padEnd(9)} publishedAt ${epochSeconds(d)}  (${isoUtc(d.released)})`);
  outln(`CHANGED   ${changed.length}  (row exists and differs - the --amend path)`);
  for (const a of changed) {
    const what = [...(a.titleChanged ? ["title"] : []), ...(a.bodyChanged ? ["body"] : [])].join(" and ");
    outln(`  ${a.draft.version.padEnd(9)} ${what}  (${a.row.status})`);
  }
  outln(`IDENTICAL ${identical.length}  (nothing to do)`);

  // --- what the amendments would change --------------------------------------
  if (changed.length > 0) {
    outln("\n----- what --amend would change -----");
    for (const a of changed) {
      outln(`\n${a.draft.version}`);
      if (a.titleChanged) {
        outln("  title");
        outln(`  - ${a.row.title}`);
        outln(`  + ${a.draft.title}`);
      }
      if (a.bodyChanged) {
        outln("  body");
        for (const line of diffLines(a.row.body, a.draft.body)) outln(line);
      }
    }
    outln("\n----- end of changes -----");
  }

  if (missing.length === 0 && changed.length === 0) {
    outln("\nNothing to do: every draft matches its live row.");
    reviewReminder();
    return 0;
  }

  // --- the SQL, each behind its own guard ------------------------------------
  const insert = missing.length === 0 ? "" : insertSql(missing);
  const update = changed.length === 0 ? "" : updateSql(changed);
  if (insert !== "") {
    const guard = sqlIsInsertOnly(insert);
    if (guard != null) {
      errln(`Refusing: ${guard}.`);
      return 2;
    }
    outln("\n----- INSERT SQL (what --write runs) -----");
    out(insert);
    outln("----- end -----");
  }
  if (update !== "") {
    const guard = sqlIsAmendOnly(update);
    if (guard != null) {
      errln(`Refusing: ${guard}.`);
      return 2;
    }
    outln("\n----- UPDATE SQL (what --amend runs) -----");
    out(update);
    outln("----- end -----");
  }

  if (!opts.mutating) {
    outln("\nDRY RUN. Nothing was written.");
    if (missing.length > 0) outln(`  --write  inserts the ${missing.length} missing entr(ies).`);
    if (changed.length > 0) outln(`  --amend  updates the ${changed.length} changed entr(ies).`);
    reviewReminder();
    return 0;
  }

  // --- one backup covers whichever paths this run is taking -------------------
  const backupDir = opts.backupDir ?? defaultBackupDir();
  mkdirSync(backupDir, { recursive: true });
  const stamp = isoUtc(nowMicros()).replace(/[:.]/g, "-");
  const backupPath = `${backupDir}${sep}${TABLE}-${stamp}.sql`;

  outln(`\nBacking up the ${TABLE} table ...`);
  if (!exportTable(authRepo, backupPath)) {
    errln("Stopping before any write. Nothing was changed.");
    return 2;
  }
  outln(`Backup written: ${backupPath}`);

  let failed = false;

  if (opts.write) {
    if (missing.length === 0) {
      outln("\n--write: nothing is missing, so nothing to insert.");
    } else {
      failed =
        !apply({
          authRepo,
          sql: insert,
          sqlPath: `${backupDir}${sep}insert-${stamp}.sql`,
          verb: "insert",
          count: missing.length,
          what: `inserts ${missing.length} published row(s) into`,
          versions: missing.map((d) => d.version),
          verify: (after) => missing.filter((d) => !after.has(d.version)).map((d) => d.version),
        }) || failed;
    }
  }

  if (opts.amend) {
    if (changed.length === 0) {
      outln("\n--amend: nothing differs, so nothing to update.");
    } else {
      failed =
        !apply({
          authRepo,
          sql: update,
          sqlPath: `${backupDir}${sep}amend-${stamp}.sql`,
          verb: "amend",
          count: changed.length,
          what: `rewrites the title and body of ${changed.length} row(s) in`,
          versions: changed.map((a) => a.draft.version),
          verify: (after) =>
            changed
              .filter((a) => after.get(a.draft.version)?.title !== a.draft.title || after.get(a.draft.version)?.body !== a.draft.body)
              .map((a) => a.draft.version),
        }) || failed;
    }
  }

  const touched = [...(opts.write ? missing.map((d) => d.version) : []), ...(opts.amend ? changed.map((a) => a.draft.version) : [])];
  outln(`
UNDO, if needed (by hand; this tool only inserts and amends):
  Everything this run touched is in the ${TABLE} table, product ${PRODUCT},
  under one of these versions:
    ${touched.join(", ")}
  The table as it stood BEFORE this run is at
    ${backupPath}

${CHANGELOG_URL} catches up within five minutes.`);
  reviewReminder();
  return failed ? 1 : 0;
}

/**
 * One mutating pass: show the SQL's destination, take a typed confirmation,
 * run the file, then READ THE TABLE BACK and say which entries actually
 * landed rather than trusting the exit code.
 */
function apply({ authRepo, sql, sqlPath, verb, count, what, versions, verify }) {
  writeFileSync(sqlPath, sql);
  outln(`\nSQL written: ${sqlPath}`);
  outln(`This ${what} the LIVE ${TABLE} table of the ${DATABASE} database:`);
  outln(`  ${versions.join(", ")}`);
  outln(`Type   ${verb} ${count}   to continue, anything else to stop.`);
  out("> ");
  if (readLine()?.trim() !== `${verb} ${count}`) {
    outln(`Stopped. Nothing was ${verb}ed. The backup and SQL files are left in place.`);
    return false;
  }

  outln("\nRunning (wrangler may ask you to confirm once more) ...");
  const ran = executeFile(authRepo, sqlPath);

  const after = liveRows(authRepo);
  if (after == null) {
    outln("The read-back failed, so this run cannot say what landed. Rerun the dry run to see the real state.");
    return false;
  }
  const outstanding = verify(after);
  const done = versions.filter((v) => !outstanding.includes(v));
  outln(`\n${verb === "insert" ? "Inserted" : "Amended"} (verified by reading the table back): ${done.length === 0 ? "none" : done.join(", ")}`);
  if (outstanding.length > 0) {
    outln(`NOT ${verb}ed: ${outstanding.join(", ")}`);
    outln("Rerun the same command: it reads the table first and only does what is still outstanding.");
  }
  return ran && outstanding.length === 0;
}

function defaultBackupDir() {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? tmpdir();
  return `${home}${sep}commandslate-release-notes-backups`;
}

function reviewReminder() {
  outln(`
READ EVERY ENTRY AS A STRANGER WOULD before it goes live. The changelog is a
public page read by customers and competitors. Nothing internal, identifying,
security-specific, unreleased or embarrassing belongs there. If in doubt, cut
the line. Short lines, plain verbs, no explanations.`);
}

const opts = parseOptions(process.argv.slice(2));
if (opts == null) {
  usage();
  process.exitCode = 2;
} else {
  process.exitCode = opts.checkOnly ? check(opts) : run(opts);
}
