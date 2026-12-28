// A paired computer as a phone's feed holds it: its engine on the feed's own
// connection (`link.ts`), what it can run, and the threads it has in the
// spaces a phone sees. A phone names one by a digest. Nothing here holds an
// address, a certificate or a token: those stay in the environment manager.
import { createHash } from "node:crypto";

import type { Reply } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import type { AskHost } from "../hostFiles.ts";
import { canServePhones, type PhoneAgent, type PhoneEnvironment, type PhoneThread } from "../../shared/phone.ts";
import { l10n } from "../../renderer/l10n.ts";

/**
 * One engine as the feed asks it. [input] types into a session; an engine link
 * that cannot has none, and a phone's terminals are then read-only.
 */
export type FeedEngine = { ask: (body: RequestBody, timeoutMs?: number) => Promise<Reply>; input?: (sessionId: string, data: string) => void; capabilities?: readonly string[] };

/** An ask with no answer to use: the engine's own no ([said]), or a connection that brought none. */
export class AskFailed extends Error {
  readonly said: boolean;
  readonly code?: string;
  constructor(reason: string, said: boolean, code?: string) {
    super(reason);
    this.said = said;
    this.code = code;
  }
}

/** An ask the feed turns down, with why in the engine's words when it is the engine's no. */
export class Refused extends Error {
  readonly code?: string;
  /** Whether it is a paired computer's own no, not this feed's and not a lost connection. */
  readonly said: boolean;
  constructor(why: string, code?: string, said = false) {
    super(why);
    this.code = code;
    this.said = said;
  }
}

/** A thread a phone is listed, with what only the feed knows: where it is. */
export type Listed = PhoneThread & {
  /** Its space's folder on the computer it is on. */
  workspaceDir: string;
  /** The paired computer it is on, by the store's id, and its space's folder here; both absent for this computer. */
  env?: string;
  home?: string;
  /** The move its engine has begun and not ended. */
  mark?: { moveId: string; to: string; at?: string };
};

const digest = (of: string): string => createHash("sha256").update(of).digest("hex").slice(0, 32);
/** A paired computer as a phone names it. */
export const environmentId = (env: string): string => digest(`environment:${env}`);

/** [text] with every absolute path cut to its last name: another computer's folders are not a phone's to read. */
export const pathless = (text: string): string =>
  text.replace(/(["'“‘`])(?:[A-Za-z]:[\\/]|\\\\|~?\/)([^"'”’`\n]*)/g, (_, quote: string, rest: string) => quote + leafOf(rest)).replace(/(?<![\w:/\\.~"'“‘`])(?:[A-Za-z]:[\\/]|\\\\|~?\/)[^\s"'“”`,;]+/g, leafOf);
const leafOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? "";

export class Computer implements FeedEngine {
  readonly env: string;
  readonly id: string;
  name: string;
  /** Its engine on the feed's connection; null while it is away. */
  engine: FeedEngine | null = null;
  agents: PhoneAgent[] = [];
  /** Its own folder for each space of this computer that it mirrors, by the folder here. */
  readonly spaces = new Map<string, string>();
  /** Those of its folders that are projects of its own, not mirrors: their settings are not loosened from here. */
  own: ReadonlySet<string> = new Set();
  /** The spaces of here it was asked for a project of its own for, on this connection. */
  readonly sought = new Set<string>();
  /** Its threads in each of those spaces, by the folder here; the last read ones while it is away. */
  readonly threads = new Map<string, Listed[]>();
  /** Whether its threads were read since it was first heard of. */
  read = false;
  reading: Promise<void> | null = null;
  settling: NodeJS.Timeout | undefined;

  constructor(env: string, name: string) {
    this.env = env;
    this.id = environmentId(env);
    this.name = name;
  }

  /** Whether it is there with an engine new enough for a phone's asks. */
  get ready(): boolean {
    return this.engine !== null && canServePhones(this.engine.capabilities);
  }

  get capabilities(): readonly string[] {
    return this.engine?.capabilities ?? [];
  }

  /** Throws, in words for the phone, when it cannot be asked now. */
  check(): void {
    if (!this.engine) throw new Refused(l10n.environments.disabledOffline(this.name));
    if (!this.ready) throw new Refused(`${this.name} runs a CommandSlate too old for this: update it first`);
  }

  /** Asks its engine. A no is refused in that engine's words without its paths; no answer, by its name. */
  async ask(body: RequestBody, timeoutMs?: number): Promise<Reply> {
    this.check();
    const engine = this.engine!;
    let reply: Reply;
    try {
      reply = await engine.ask(body, timeoutMs);
    } catch (error) {
      const failed = error instanceof AskFailed ? error : null;
      if (failed?.said) throw new Refused(pathless(failed.message) || `${this.name} said no`, failed.code, true);
      throw new Refused(this.engine === engine ? `${this.name} did not answer` : l10n.environments.disabledOffline(this.name));
    }
    if (reply.type === "error") throw new Refused(pathless(reply.message ?? "") || `${this.name} said no`, reply.code, true);
    return reply;
  }

  /** [ask] as the window's helpers for a paired computer's files make theirs. */
  readonly asHost: AskHost = (_env, body, timeoutMs) =>
    this.ask(body, timeoutMs).then(
      (reply) => ({ ok: true as const, reply }),
      (error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error), ...(error instanceof Refused && error.code ? { code: error.code } : {}) }),
    );

  /** Whether a file can be sent there. */
  get takesFiles(): boolean {
    return this.capabilities.includes("files1");
  }

  input(sessionId: string, data: string): void {
    this.engine?.input?.(sessionId, data);
  }

  /** What a phone is told of it. */
  view(): PhoneEnvironment {
    return { id: this.id, name: this.name.slice(0, 120), ready: this.ready, ...(this.ready ? { agents: this.agents, ...(this.takesFiles ? { photos: true as const } : {}) } : {}) };
  }
}
