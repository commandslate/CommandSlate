// Neutral sample deploys for Source Control's Deploy section: the two
// targets as `deployStatus` answers them, the CLIs' sign-ins, and the
// answers of a preview, production, logs and a secret (deploy1).
import type { DeployRecord, DeployRepo, DeployTarget } from "../../src/engine/wire.ts";
import type { AskHandler } from "../mocks/index.ts";
import { API_CHECKOUT, ROOT, WEB_CHECKOUT } from "./git.ts";

const COMMIT = "9f3c2a1b7e044d5d0a9c34c8e21f3b7f6d22a6d5";
const MAIN_COMMIT = "3b7f6d2a6d5e01f5c4b90e4b3a8c1d2e3f405162";

/** acme-api, a Worker on its feature branch, with production planned from the main checkout. */
export const WORKER_REPO: DeployRepo = {
  dir: API_CHECKOUT.path,
  repo: "acme-api",
  branch: "feature/rate-limits",
  commit: COMMIT,
  detection: {
    project: "acme-api",
    summary: "Worker acme-api from wrangler.jsonc, built with npm run build.",
    configPath: `${API_CHECKOUT.path}/wrangler.jsonc`,
    details: ["main: src/index.ts", "compatibility_date: 2026-01-15"],
  },
  production: { dir: `${ROOT}/acme-api`, what: "acme-api", branch: "main", commit: MAIN_COMMIT, dirty: false, steps: ["npm ci", "npm run build", "wrangler deploy"] },
};

/** The same repo with its main checkout dirty: production says so before it runs. */
export const WORKER_REPO_DIRTY: DeployRepo = { ...WORKER_REPO, production: { ...WORKER_REPO.production!, dirty: true } };

/** A preview that cannot work from here: a D1 database the preview has no copy of. */
export const WORKER_REPO_BLOCKED: DeployRepo = {
  ...WORKER_REPO,
  detection: { ...WORKER_REPO.detection!, previewBlocker: "The Worker binds a D1 database, which a preview version cannot use. Deploy production instead." },
};

/** Production refused: the main checkout is not on main. */
export const WORKER_REPO_REFUSED: DeployRepo = {
  ...WORKER_REPO,
  production: { ...WORKER_REPO.production!, branch: "spike/redis-buckets", refusal: "The main checkout is on spike/redis-buckets, not main. Switch it to main first." },
};

/** acme-web, linked to a Vercel project. */
const VERCEL_REPO: DeployRepo = {
  dir: WEB_CHECKOUT.path,
  repo: "acme-web",
  branch: "main",
  commit: MAIN_COMMIT,
  detection: { project: "acme-web", summary: "Vercel project acme-web, linked in .vercel/project.json.", configPath: `${WEB_CHECKOUT.path}/.vercel/project.json`, details: ["team: acme"] },
  production: { dir: WEB_CHECKOUT.path, what: "acme-web", branch: "main", commit: MAIN_COMMIT, dirty: false, steps: ["vercel deploy --prod"] },
};

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const PREVIEWS: DeployRecord[] = [
  { target: "cloudflare", project: "acme-api", repo: "acme-api", branch: "feature/rate-limits", url: "https://3f1c2a9e-acme-api.acme.workers.dev", aliasUrl: "https://feature-rate-limits-acme-api.acme.workers.dev", at: minutesAgo(12), by: "operator", commit: COMMIT },
  { target: "cloudflare", project: "acme-api", repo: "acme-api", branch: "fix/socket-timeouts", url: "https://8b2d71c0-acme-api.acme.workers.dev", at: minutesAgo(190), by: "t-2d7b3" },
];

const PRODUCTION: DeployRecord[] = [
  { target: "cloudflare", project: "acme-api", repo: "acme-api", branch: "main", targets: ["https://api.acme.example"], at: minutesAgo(60 * 26), by: "operator", commit: MAIN_COMMIT },
];

const BASE = {
  noun: "Worker",
  bin: "wrangler",
  secretScopes: [] as string[],
  setUpLabel: "Add wrangler.jsonc",
  setUpExplanation: "Writes a starter wrangler.jsonc that deploys this repo as a Worker.",
  setUpInMainCheckout: false,
};

/** Cloudflare on, with the repo's own wrangler, a Worker repo and one it does not deploy. */
export const CLOUDFLARE: DeployTarget = {
  ...BASE,
  id: "cloudflare",
  label: "Cloudflare",
  version: "1.5.0",
  enabled: true,
  cli: { source: "project", describe: "wrangler from acme-api/node_modules" },
  repos: [WORKER_REPO],
  unclaimed: [{ dir: WEB_CHECKOUT.path, repo: "acme-web", branch: "main", commit: MAIN_COMMIT }],
  previews: PREVIEWS,
  production: PRODUCTION,
};

/** Vercel switched off: it lists no repos. */
export const VERCEL_OFF: DeployTarget = {
  id: "vercel",
  label: "Vercel",
  version: "1.0.0",
  enabled: false,
  noun: "project",
  bin: "vercel",
  cli: null,
  secretScopes: ["production", "preview", "development"],
  setUpLabel: "Link to Vercel",
  setUpExplanation: "Runs vercel link in the repo's main checkout.",
  setUpInMainCheckout: true,
  repos: [],
  unclaimed: [],
  previews: [],
  production: [],
};

/** Vercel on, installed globally, with a linked repo. */
export const VERCEL_ON: DeployTarget = { ...VERCEL_OFF, enabled: true, cli: { source: "global", describe: "vercel on PATH" }, repos: [VERCEL_REPO] };

/** Cloudflare on with no CLI anywhere. */
export const CLOUDFLARE_NO_CLI: DeployTarget = { ...CLOUDFLARE, cli: null, previews: [], production: [] };

/** Cloudflare on, its CLI only reachable through npx. */
export const CLOUDFLARE_NPX: DeployTarget = { ...CLOUDFLARE, cli: { source: "npx", describe: "npx --yes wrangler" } };

export const deployStatus =
  (targets: DeployTarget[], more: { nodeFound?: boolean; npmFound?: boolean } = {}): AskHandler<"deployStatus"> =>
  () => ({ type: "deployStatus", nodeFound: more.nodeFound ?? true, npmFound: more.npmFound ?? true, targets });

export const signedIn: AskHandler<"deployAccount"> = ({ target }) => ({ type: "deployAccount", target, loggedIn: true, installed: true, who: "sample@example.com", detail: "Account: Acme (3e1f…)" });

export const signedOut: AskHandler<"deployAccount"> = ({ target }) => ({ type: "deployAccount", target, loggedIn: false, installed: true });

/** "deployed" carries its own ok, so it goes back as a whole answer. */
const deployed = (ok: boolean, message: string, more: { url?: string; log?: string } = {}) => ({ ok: true as const, reply: { type: "deployed" as const, ok, message, ...more } });

export const previewShipped = () => deployed(true, "Preview of feature/rate-limits is live.", { url: "https://feature-rate-limits-acme-api.acme.workers.dev" });

export const previewFailed = () =>
  deployed(false, "The build failed: npm run build exited 1.", { log: "> acme-api@2.5.0 build\n> tsc -p .\n\nsrc/limits/bucket.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'." });

export const productionShipped = () => deployed(true, "acme-api is live in production.", { url: "https://api.acme.example" });

export const secretSet = () => deployed(true, "API_TOKEN is set on acme-api.");

const LOG_LINES = [
  "GET https://api.acme.example/v1/orders - Ok @ 14:02:11",
  '  (log) rate limit: key=ak_live_… tokens=9',
  "GET https://api.acme.example/v1/orders/412 - Ok @ 14:02:13",
  "POST https://api.acme.example/v1/orders - Exceeded rate limit @ 14:02:15",
];

export const deployLogs =
  (lines: string[] = LOG_LINES): AskHandler<"deployLogs"> =>
  ({ target }) => ({ ok: true, reply: { type: "deployLogs", target, ok: true, project: "acme-api", lines } });
