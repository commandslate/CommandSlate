// An API key of the operator's for the voice call (Claude's, ElevenLabs'), encrypted with the OS
// keychain in a file under `<data>/voice/`. It is never in the call's settings
// file or log, and no window is ever given it back.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { TokenVault } from "../environmentsStore.ts";

export type CallKey = { has(): boolean; get(): string | null; set(key: string | null): void };

export function callKey(file: string, vault: TokenVault): CallKey {
  const get = () => {
    try {
      return vault.decrypt(readFileSync(file, "utf8").trim());
    } catch {
      return null;
    }
  };
  return {
    has: () => get() !== null,
    get,
    set(key) {
      if (!key) return rmSync(file, { force: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${vault.encrypt(key)}\n`, { mode: 0o600 });
      if (process.platform !== "win32") chmodSync(file, 0o600);
    },
  };
}
