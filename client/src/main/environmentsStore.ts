// Persistent store for paired remote environments (env1).
// Environment metadata lives in `<dataDir>/environments/client.json`;
// per-device tokens are encrypted with the OS keychain (`safeStorage`) and
// kept in `<dataDir>/environments/tokens.json` (0600 on Unix).
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Route } from "../engine/transport.ts";
import type { TokenKeeping } from "../shared/bridge.ts";

export type StoredEnvironment = {
  readonly id: string;
  readonly name: string;
  readonly deviceId: string;
  readonly pinnedCert: string;
  readonly routes: readonly Route[];
  readonly addedAt: string;
};

export interface TokenVault {
  readonly encrypt: (plain: string) => string;
  readonly decrypt: (stored: string) => string | null;
  /** Whether what `encrypt` seals is held by a real keychain, not a key built into the app. */
  readonly keychain?: () => boolean;
}



/**
 * Default vault backed by Electron's `safeStorage` (OS keychain on macOS,
 * Secret Service/KWallet on Linux, DPAPI on Windows). Falls back to tagged
 * base64 only when `safeStorage` is unavailable (e.g. headless CI).
 */
export function electronTokenVault(safeStorage?: {
  isEncryptionAvailable: () => boolean;
  encryptString: (s: string) => Buffer;
  decryptString: (b: Buffer) => string;
  getSelectedStorageBackend?: () => string;
}): TokenVault {
  return {
    // On Linux with no keyring Electron still "encrypts", with a fixed key: `basic_text`.
    keychain() {
      if (process.platform !== "linux") return true;
      try {
        return safeStorage?.getSelectedStorageBackend?.() !== "basic_text";
      } catch {
        return true;
      }
    },
    encrypt(plain: string): string {
      if (safeStorage?.isEncryptionAvailable()) {
        return `enc:${safeStorage.encryptString(plain).toString("base64")}`;
      }
      return `plain:${Buffer.from(plain, "utf8").toString("base64")}`;
    },
    decrypt(stored: string): string | null {
      if (stored.startsWith("enc:")) {
        if (!safeStorage?.isEncryptionAvailable()) return null;
        try {
          return safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
        } catch {
          return null;
        }
      }
      if (stored.startsWith("plain:")) {
        try {
          return Buffer.from(stored.slice(6), "base64").toString("utf8");
        } catch {
          return null;
        }
      }
      return null;
    },
  };
}

/** Writes [body] to [path] whole or not at all, readable by this account only. */
export function writePrivateAtomic(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best-effort on filesystems without POSIX modes.
    }
  }
  renameSync(tmp, path);
}

/**
 * [path]'s JSON, or null when there is none. A file that is there but does
 * not parse is moved aside as `<name>.damaged-<ms>` first, so the next save
 * starts clean without writing over the pairings it held: they can be
 * recovered by hand rather than silently lost.
 */
export function readJson(path: string): unknown {
  let body: string;
  try {
    body = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  try {
    return JSON.parse(body);
  } catch {
    try {
      renameSync(path, `${path}.damaged-${Date.now()}`);
    } catch {
      // Left where it is: the next save replaces it, as it always did.
    }
    return null;
  }
}

type DiskState = {
  environments: StoredEnvironment[];
  spaceDefaults: Record<string, string>;
};

export class EnvironmentsStore {
  private readonly dir: string;
  private readonly metaPath: string;
  private readonly tokensPath: string;
  private readonly vault: TokenVault;
  private state: DiskState;
  private tokens: Record<string, string>;

  constructor(dataDir: string, vault: TokenVault) {
    this.dir = join(dataDir, "environments");
    this.metaPath = join(this.dir, "client.json");
    this.tokensPath = join(this.dir, "tokens.json");
    this.vault = vault;
    this.state = this.loadMeta();
    this.tokens = this.loadTokens();
  }

  private loadMeta(): DiskState {
    const parsed = readJson(this.metaPath) as Partial<DiskState> | null;
    if (!parsed || typeof parsed !== "object") return { environments: [], spaceDefaults: {} };
    return {
      environments: Array.isArray(parsed.environments) ? parsed.environments : [],
      spaceDefaults: parsed.spaceDefaults && typeof parsed.spaceDefaults === "object" ? parsed.spaceDefaults : {},
    };
  }

  private loadTokens(): Record<string, string> {
    const parsed = readJson(this.tokensPath);
    const out: Record<string, string> = {};
    if (!parsed || typeof parsed !== "object") return out;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }

  private saveMeta(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivateAtomic(this.metaPath, JSON.stringify(this.state, null, 2));
  }

  private saveTokens(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivateAtomic(this.tokensPath, JSON.stringify(this.tokens, null, 2));
  }

  list(): readonly StoredEnvironment[] {
    return this.state.environments;
  }

  get(id: string): StoredEnvironment | undefined {
    return this.state.environments.find((e) => e.id === id);
  }

  getToken(id: string): string | null {
    const raw = this.tokens[id];
    return raw ? this.vault.decrypt(raw) : null;
  }

  /** How [id]'s token is kept, or undefined when it has none. */
  tokenKeeping(id: string): TokenKeeping | undefined {
    const raw = this.tokens[id];
    if (!raw) return undefined;
    if (this.vault.decrypt(raw) === null) return "unreadable";
    return raw.startsWith("enc:") && (this.vault.keychain?.() ?? true) ? "keychain" : "file";
  }

  add(env: StoredEnvironment, deviceToken: string): void {
    this.state.environments = [...this.state.environments.filter((e) => e.id !== env.id), env];
    this.tokens[env.id] = this.vault.encrypt(deviceToken);
    this.saveMeta();
    this.saveTokens();
  }

  rename(id: string, name: string): StoredEnvironment | null {
    const trimmed = name.trim();
    if (!trimmed) return null;
    let updated: StoredEnvironment | null = null;
    this.state.environments = this.state.environments.map((e) => {
      if (e.id !== id) return e;
      updated = { ...e, name: trimmed };
      return updated;
    });
    if (updated) this.saveMeta();
    return updated;
  }

  /** Adds [route] to [id]'s, tried after the ones it has; one to the same place replaces the old. */
  addRoute(id: string, route: Route): StoredEnvironment | null {
    const same = (r: Route) => r.kind === route.kind && JSON.stringify({ ...r, port: 0 }) === JSON.stringify({ ...route, port: 0 });
    let updated: StoredEnvironment | null = null;
    this.state.environments = this.state.environments.map((e) => {
      if (e.id !== id) return e;
      updated = { ...e, routes: [...e.routes.filter((r) => !same(r)), route] };
      return updated;
    });
    if (updated) this.saveMeta();
    return updated;
  }

  /**
   * Points [id]'s network route at [host]:[port], where the computer with its
   * pinned certificate now answers (its address changed). The route keeps its
   * place in the order; one is added when it had none.
   */
  moveLanRoute(id: string, host: string, port: number): StoredEnvironment | null {
    let updated: StoredEnvironment | null = null;
    this.state.environments = this.state.environments.map((e) => {
      if (e.id !== id) return e;
      const lan: Route = { kind: "lan", host, port };
      const had = e.routes.some((r) => r.kind === "lan");
      updated = { ...e, routes: had ? e.routes.map((r) => (r.kind === "lan" ? lan : r)) : [lan, ...e.routes] };
      return updated;
    });
    if (updated) this.saveMeta();
    return updated;
  }

  /** Keeps [deviceToken] for [id], an environment paired again: its id, and every space that names it, stay. */
  replaceToken(id: string, deviceId: string, deviceToken: string, route?: Route): StoredEnvironment | null {
    const env = this.get(id);
    if (!env) return null;
    const updated: StoredEnvironment = { ...env, deviceId, routes: route ? [...env.routes.filter((r) => r.kind !== route.kind), route] : env.routes };
    // In its place in the list, as the operator ordered it.
    this.state.environments = this.state.environments.map((e) => (e.id === id ? updated : e));
    this.tokens[id] = this.vault.encrypt(deviceToken);
    this.saveMeta();
    this.saveTokens();
    return updated;
  }

  remove(id: string): boolean {
    const before = this.state.environments.length;
    this.state.environments = this.state.environments.filter((e) => e.id !== id);
    delete this.tokens[id];
    for (const [space, chosen] of Object.entries(this.state.spaceDefaults)) {
      if (chosen === id) delete this.state.spaceDefaults[space];
    }
    if (this.state.environments.length !== before) {
      this.saveMeta();
      this.saveTokens();
      return true;
    }
    return false;
  }

  spaceDefaults(): Record<string, string> {
    return { ...this.state.spaceDefaults };
  }

  setSpaceDefault(spaceKey: string, environmentId: string): void {
    if (!spaceKey) return;
    if (environmentId === "local") {
      delete this.state.spaceDefaults[spaceKey];
    } else {
      this.state.spaceDefaults[spaceKey] = environmentId;
    }
    this.saveMeta();
  }
}
