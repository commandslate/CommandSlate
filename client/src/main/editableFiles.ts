// The Explorer's editor, answered: which checkout a page means is the
// engine's to say, never the page's, and `checkoutText.ts` holds the path to
// it. A page names a repo of a thread, a project or a teammate; no absolute
// path comes from it.
import { CHANNEL, type EditableRead, type EditableSaved, type EditSource, type HostFileSource, type RequestBody, type TextFormat } from "../shared/bridge.ts";
import { readHostText, readText, saveHostText, saveText } from "./checkoutText.ts";
import { handle } from "./handlers.ts";
import type { AskHost } from "./hostFiles.ts";

/** How long a checkout's folder is trusted for a read; an open file is reread every few seconds. A save always asks. */
const ROOT_KEPT_MS = 60_000;

const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1);

function sourceOf(value: unknown): (HostFileSource & { environmentId?: string }) | null {
  const s = value as Record<string, unknown> | null;
  const text = (key: string) => (typeof s?.[key] === "string" && s[key] ? { [key]: s[key] as string } : {});
  if (typeof s?.workspaceDir !== "string" || typeof s.repo !== "string" || typeof s.path !== "string") return null;
  return { workspaceDir: s.workspaceDir, repo: s.repo, path: s.path, ...text("threadId"), ...text("folder"), ...text("teammateId"), ...text("environmentId") };
}

function formatOf(value: unknown): TextFormat {
  const f = value as Partial<TextFormat> | null;
  return {
    encoding: f?.encoding === "utf16le" || f?.encoding === "utf16be" ? f.encoding : "utf8",
    // UTF-16 is only read by its mark, so it is never written without.
    bom: f?.bom === true || f?.encoding === "utf16le" || f?.encoding === "utf16be",
    eol: f?.eol === "\r\n" || f?.eol === "\r" ? f.eol : "\n",
  };
}

/**
 * [askLocal] asks this computer's engine and [askHost] a paired one's;
 * [canSave] says whether that one checks a save against the version read
 * (fedit1). Without it a save could write over an agent's work, so its files
 * are only shown.
 */
export function serveEditableFiles(askLocal: (body: RequestBody) => ReturnType<AskHost>, askHost: AskHost, canSave: (environmentId: string) => boolean): void {
  const roots = new Map<string, { root: string; at: number }>();

  /** The folder of the checkout [source] names, as the engine has it now; null when it has none. */
  const rootOf = async ({ workspaceDir, threadId, folder, teammateId, repo }: HostFileSource, fresh: boolean): Promise<string | null> => {
    const key = JSON.stringify([workspaceDir, threadId, folder, teammateId, repo]);
    const kept = roots.get(key);
    if (!fresh && kept && Date.now() - kept.at < ROOT_KEPT_MS) return kept.root;
    const answer = await askLocal({ type: "threadGit", workspaceDir, threadId, folder, teammateId });
    roots.delete(key);
    if (!answer.ok || answer.reply.type !== "threadGit") return null;
    const root = answer.reply.checkouts.find((checkout) => leaf(checkout.folder) === repo)?.path;
    if (!root) return null;
    roots.set(key, { root, at: Date.now() });
    return root;
  };

  handle(CHANNEL.readEditable, async (_, asked: unknown, known: unknown): Promise<EditableRead> => {
    const source = sourceOf(asked);
    if (!source) return { kind: "refused", why: "outside" };
    const { environmentId, ...at } = source;
    const have = typeof known === "string" ? known : undefined;
    if (environmentId) return canSave(environmentId) ? readHostText(askHost, environmentId, at, have) : { kind: "refused", why: "hostTooOld" };
    const root = await rootOf(at, false);
    return root ? readText(root, at.path, have) : { kind: "refused", why: "missing" };
  });

  handle(CHANNEL.saveEditable, async (_, asked: unknown, text: unknown, expect: unknown, format: unknown): Promise<EditableSaved> => {
    const source = sourceOf(asked);
    if (!source || typeof text !== "string" || (expect !== null && typeof expect !== "string")) return { ok: false, why: "outside" };
    const { environmentId, ...at } = source;
    if (environmentId) return canSave(environmentId) ? saveHostText(askHost, environmentId, at, text, expect, formatOf(format)) : { ok: false, why: "hostTooOld" };
    const root = await rootOf(at, true);
    return root ? saveText(root, at.path, text, expect, formatOf(format)) : { ok: false, why: "failed" };
  });
}
