// New projects a phone makes: started from words, or cloned from a link. Both
// run on the app's own connection to this computer's engine, so a clone goes
// on while the phone sleeps. The phone gives a name and a link and no more:
// the folder is picked here, and no words of git's or the engine's reach a
// phone with a path or a credential in them.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Reply, Workspace } from "../../engine/wire.ts";
import { l10n } from "../../renderer/l10n.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { nameFromLink, repoLinksIn, spaceFolderName } from "../../shared/newProject.ts";
import type { PhoneMaking } from "../../shared/phone.ts";
import { timeoutOf } from "../askTimeouts.ts";
import { pathless, Refused } from "./computers.ts";
import type { SteadyAsk } from "./moves.ts";
import { repoLink } from "./policy.ts";

/** The most clones phones have running at once. */
const MAX_CLONES = 2;
/** How long an ended clone is still told of. */
const KEPT_MS = 60 * 60_000;
const MAX_KEPT = 20;
const MAX_WHY = 400;

type Entry = PhoneMaking & { endedAt?: number };
type Folder = { path: string; /** Made by this ask, so its to take away again. */ made: boolean; release: () => void };

const escaped = (words: string): string => words.replace(/[.*+?^${}()|[\]]/g, "\\$&");

/** [words] of git or the engine for a phone: each of [paths] and what follows it, every other path and any credential in a link cut. */
export function wordsForPhone(words: string, paths: string[] = []): string {
  let out = words;
  for (const path of [...paths].filter((one) => one.length > 1).sort((a, b) => b.length - a.length)) {
    const spelled = path.replace(/[\\/]+$/, "").split(/[\\/]+/).map(escaped).join("[\\\\/]+");
    out = out.replace(new RegExp(`${spelled}(?:[\\\\/]+[^\\s'"\`,;]*)?`, "gi"), (found) => found.split(/[\\/]+/).filter(Boolean).pop() ?? "");
  }
  out = out
    .replace(/\bfile:\/+/gi, "/")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/'"]*@/gi, "$1")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s'"?#]*)[?#][^\s'"]*/gi, "$1");
  return pathless(out).trim().slice(0, MAX_WHY);
}

/** The project another of the name [key], lowercased, would be taken for. */
const takenBy = (spaces: Workspace[], key: string): Workspace | undefined => spaces.find((one) => one.label.toLowerCase() === key || one.name.toLowerCase() === key);

export class PhoneProjects {
  private readonly entries = new Map<string, Entry>();
  /** Names being made into a project now, lowercased. */
  private readonly naming = new Set<string>();
  /** Folders picked for a project not saved yet, by name. */
  private readonly claimed = new Set<string>();
  /** Projects made here whose first thread never started, by lowercased name: asked for again, each is used. */
  private readonly unstarted = new Map<string, string>();
  /** Clones running, for the cap. */
  private running = 0;

  constructor(
    private readonly steady: SteadyAsk,
    private readonly changed: () => void,
    /** Lists [space], just saved, its threads to start on the paired computer [env], and answers with its id as a phone knows it. */
    private readonly made: (space: Workspace, env?: string) => Promise<string>,
  ) {}

  /** The clones a phone is told of: those running, and those that ended lately. */
  list(): PhoneMaking[] {
    for (const [id, entry] of this.entries) if (entry.endedAt !== undefined && Date.now() - entry.endedAt > KEPT_MS) this.entries.delete(id);
    return [...this.entries.values()].map(({ endedAt: _, ...told }) => told);
  }

  /** A project named [name] with no code, and what [begin] starts in it. One made before whose start failed is taken up again. */
  async fresh<T>(name: string, begin: (space: Workspace) => Promise<T>): Promise<{ project: string; begun: T }> {
    const release = this.hold(name);
    try {
      const key = name.toLowerCase();
      const spaces = await this.spaces();
      const taken = takenBy(spaces, key);
      if (taken && this.unstarted.get(key) !== taken.workspaceDir) throw new Refused(l10n.newProjectBox.taken(name));
      const space = taken ?? (await this.empty(name, spaces));
      this.unstarted.set(key, space.workspaceDir);
      const project = await this.made(space);
      const begun = await begin(space).catch((error: unknown) => {
        const why = error instanceof Error ? wordsForPhone(error.message, [space.root ?? "", homedir()]) : "";
        throw new Refused(`${name} was made, but its first thread did not start${why ? ` (${why})` : ""}. Send it again to try once more in ${name}.`);
      });
      this.unstarted.delete(key);
      return { project, begun };
    } finally {
      release();
    }
  }

  /** Begins cloning [link] into a new project named [name] and answers with the clone's id; refused now when it cannot begin. */
  async clone(name: string, link: string, env?: string): Promise<string> {
    if (this.running >= MAX_CLONES) throw new Refused("two repos are being cloned already: try again when one is done");
    const release = this.hold(name);
    this.running++;
    const ended = () => {
      this.running--;
      release();
    };
    let folder: Folder;
    try {
      const spaces = await this.spaces();
      if (takenBy(spaces, name.toLowerCase())) throw new Refused(l10n.newProjectBox.taken(name));
      folder = await this.folder(name, spaces, nameFromLink(link));
    } catch (error) {
      ended();
      throw error;
    }
    const entry: Entry = { id: randomBytes(16).toString("hex"), name, state: "cloning" };
    for (const old of [...this.entries.values()].filter((one) => one.endedAt !== undefined).slice(0, Math.max(0, this.entries.size + 1 - MAX_KEPT))) this.entries.delete(old.id);
    this.entries.set(entry.id, entry);
    this.changed();
    void this.run(entry, folder, link, env).finally(() => {
      ended();
      entry.endedAt = Date.now();
      this.changed();
      setTimeout(this.changed, KEPT_MS + 1000).unref();
    });
    return entry.id;
  }

  /**
   * Sends [turn] as the first message of [threadId], the thread that sets
   * [space] up. The repos its text links are cloned into the project and put
   * on the thread first, as the agent is told they are; one that is not is
   * said in the message.
   */
  async begin(space: Workspace, threadId: string, turn: Extract<RequestBody, { type: "queueTurn" }>): Promise<void> {
    const { workspaceDir } = space;
    const missed: string[] = [];
    for (const found of repoLinksIn(turn.text)) {
      const link = repoLink(found);
      const cloned = link !== null && this.running < MAX_CLONES && (await this.linked(workspaceDir, threadId, link));
      if (!cloned) missed.push(l10n.spaceSetup.linkNotCloned(found));
    }
    await this.ask({ ...turn, text: [turn.text, ...missed].join("\n\n") }, "ok").catch(() => undefined);
  }

  private async linked(workspaceDir: string, threadId: string, url: string): Promise<boolean> {
    this.running++;
    try {
      const { path } = await this.ask({ type: "cloneRepo", workspaceDir, url }, "folder");
      await this.ask({ type: "linkFolders", workspaceDir, folders: [path] }, "foldersLinked");
      await this.ask({ type: "addRepoToThread", workspaceDir, threadId, folder: path }, "repoAdded");
      return true;
    } catch {
      return false;
    } finally {
      this.running--;
    }
  }

  private async run(entry: Entry, folder: Folder, link: string, env?: string): Promise<void> {
    const paths = [folder.path];
    let path: string;
    try {
      path = (await this.ask({ type: "cloneRepo", root: folder.path, url: link }, "folder", paths)).path;
    } catch (error) {
      await this.takeAway(folder);
      entry.state = "failed";
      entry.why = (error as Error).message;
      return;
    }
    try {
      const { workspace } = await this.ask({ type: "createWorkspace", name: entry.name, folders: [path], root: folder.path }, "workspace", paths);
      folder.release();
      entry.project = await this.made(workspace, env);
      entry.state = "done";
      // Its own logo as its picture, when the repo has one.
      void this.ask({ type: "findWorkspaceIcon", workspaceDir: workspace.workspaceDir }, "workspace").catch(() => undefined);
    } catch (error) {
      // The clone is whole, and may be all there is of it here: it is left where it is.
      folder.release();
      entry.state = "failed";
      entry.why = `It was cloned, but the project could not be saved: ${(error as Error).message}`.slice(0, MAX_WHY);
    }
  }

  /** Holds [name], so one name is never made twice at once; the answer lets it go. */
  private hold(name: string): () => void {
    const key = name.toLowerCase();
    if (this.naming.has(key)) throw new Refused(`${name} is being made already`);
    this.naming.add(key);
    return () => void this.naming.delete(key);
  }

  private async spaces(): Promise<Workspace[]> {
    return (await this.ask({ type: "workspaces" }, "workspaces")).workspaces;
  }

  private async empty(name: string, spaces: Workspace[]): Promise<Workspace> {
    const folder = await this.folder(name, spaces);
    try {
      const { workspace } = await this.ask({ type: "createWorkspace", name, folders: [], root: folder.path }, "workspace", [folder.path]);
      folder.release();
      return workspace;
    } catch (error) {
      await this.takeAway(folder);
      throw error;
    }
  }

  /**
   * The new project's folder, as the desktop picks it (`newSpaceFolder`): named
   * from [name] in the workspaces folder, one already there taken as it is
   * unless a project lives in it. One that holds a [clone] of that name is passed over too.
   */
  private async folder(name: string, spaces: Workspace[], clone?: string): Promise<Folder> {
    const { root, folders } = await this.ask({ type: "workspacesRoot", create: true }, "workspacesRoot");
    const base = spaceFolderName(name);
    const key = (path: string) => path.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
    const lived = new Set(spaces.flatMap((one) => (one.root ? [key(one.root)] : [])));
    for (let n = 1; ; n++) {
      const leaf = n === 1 ? base : `${base}-${n}`;
      const there = folders.find((one) => one.name.toLowerCase() === leaf);
      if (this.claimed.has(leaf) || (there && (lived.has(key(there.path)) || (clone && existsSync(join(there.path, clone)))))) continue;
      this.claimed.add(leaf);
      const release = () => void this.claimed.delete(leaf);
      if (there) return { path: there.path, made: false, release };
      const made = !existsSync(join(root, leaf));
      try {
        const { path } = await this.ask({ type: "createFolder", root, name: leaf }, "folder", [root]);
        return { path, made, release };
      } catch (error) {
        release();
        throw error;
      }
    }
  }

  /** Puts [folder] back as it was: gone when this ask made it, and only if nothing is in it. */
  private async takeAway(folder: Folder): Promise<void> {
    if (folder.made) await rmdir(folder.path).catch(() => undefined);
    folder.release();
  }

  private async ask<T extends Reply["type"]>(body: RequestBody, type: T, paths: string[] = []): Promise<Extract<Reply, { type: T }>> {
    const answer = await this.steady(undefined, body, timeoutOf(body.type));
    if (answer.ok && answer.reply.type === type) return answer.reply as Extract<Reply, { type: T }>;
    const words = answer.ok ? (answer.reply.type === "error" ? (answer.reply.message ?? "") : "") : answer.reason;
    throw new Refused(wordsForPhone(words, [...paths, homedir()]) || "this computer could not do that");
  }
}
