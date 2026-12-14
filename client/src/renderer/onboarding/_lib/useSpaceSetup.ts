// New project as it is set up: every way in (folders, a repo link, a
// description, or nothing) lands on one confirm screen with its name already
// filled in, from the folder, the repo, the quick model or "Untitled
// project", and editable there. Nothing is saved until it is created.
import { useEffect, useRef, useState, type DragEvent } from "react";

import type { WorkspacesRootReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import type { Tuning } from "../../providers/providers.ts";
import {
  addToSpaceDraft,
  cloneRepo,
  clonedIntoSpaceDraft,
  droppedPath,
  openSpaceDraft,
  pickFolders,
  projectNameFromFolder,
  projectNameFromLink,
  projectNameOf,
  spaceDraftRoot,
  spaceFolderName,
  startNewProject,
  suggestProjectNames,
  tildePath,
  useStore,
  workspacesRoot,
  type RepoLayout,
  type SpaceDraft,
} from "../../store.ts";
import { isRepoLink, nameFromLink } from "../../workspaces/_components/CloneDialog.tsx";

const EMPTY: SpaceDraft = { root: null, repos: [] };

/** How long the quick model has to name a described project before its first words do. */
const NAMING_MS = 8_000;

/** How the project was started: the route the confirm screen's breadcrumb names. */
export type SetupRoute = "folder" | "link" | "idea" | "blank";

/** What a described project starts with: the composer's words, model and code layout. */
export type IdeaStart = { brief: string; tuning: Tuning | null; layout: RepoLayout };

/** A repo being cloned into the project, shown as a row until it lands (or with why it did not). */
export type PendingClone = { url: string; name: string; error?: string };

/** [base] and [name] joined with the separator [base] already uses. */
const joined = (base: string, name: string) => {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.replace(/[\\/]+$/, "") + sep + name;
};

export function useSpaceSetup(options: { onOpened?: () => void } = {}) {
  const machine = useStore((s) => s.machine);
  /** Null on the first screen; the confirm screen's route once one is taken. */
  const [route, setRoute] = useState<SetupRoute | null>(null);
  const [name, setName] = useState("");
  /** What the name falls back to when the field is cleared. */
  const [fallback, setFallback] = useState("");
  const [idea, setIdea] = useState<IdeaStart | null>(null);
  /** The workspaces folder, for where a project with no folder yet will live. */
  const [root, setRoot] = useState<WorkspacesRootReply | null>(null);
  const [draft, setDraftState] = useState<SpaceDraft>(EMPTY);
  // The latest draft for work that awaits.
  const latest = useRef(draft);
  /** The folders picked on the first screen: one of them as the draft's folder means it stays where it is. */
  const [picked, setPicked] = useState<string[]>([]);
  const [clones, setClonesState] = useState<PendingClone[]>([]);
  const clonesNow = useRef(clones);
  /** Repos cloned on this screen, which say so in their row. */
  const [cloned, setCloned] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [creating, setCreating] = useState(false);
  /** Bumped on every route taken or left, so work for a route left behind lands nowhere. */
  const visit = useRef(0);
  const named = name.trim() || fallback;

  const setDraft = (next: SpaceDraft) => {
    latest.current = next;
    setDraftState(next);
  };
  const setClones = (update: (now: PendingClone[]) => PendingClone[]) => {
    clonesNow.current = update(clonesNow.current);
    setClonesState(clonesNow.current);
  };

  useEffect(() => {
    void workspacesRoot(false).then(setRoot, () => setRoot(null));
  }, []);

  /** On to the confirm screen for [next], named [as], with a fresh draft. */
  const land = (next: SetupRoute, as: string, draftNow: SpaceDraft = EMPTY) => {
    visit.current++;
    setName(as);
    setFallback(as);
    setDraft(draftNow);
    setClones(() => []);
    setCloned([]);
    setRefused(null);
    setRoute(next);
  };

  /** Back to the first screen; what was gathered is let go (a folder already made or moved stays on disk). */
  const back = () => {
    if (creating) return;
    visit.current++;
    setRoute(null);
    setIdea(null);
    setPicked([]);
    setBusy(null);
    setRefused(null);
  };

  /** Runs [work] on the first screen, saying [say] meanwhile; a refusal keeps it there. */
  const working = async (say: string, work: (still: () => boolean) => Promise<void>) => {
    if (busy) return;
    const mine = ++visit.current;
    setRefused(null);
    setBusy(say);
    try {
      await work(() => visit.current === mine);
    } catch (e) {
      if (visit.current === mine) setRefused((e as Error).message);
    } finally {
      if (visit.current === mine || visit.current === mine + 1) setBusy(null);
    }
  };

  /** Folders dropped or picked: a folder of repos stays where it is with its repos listed; a repo is moved into the project's folder. Named after the first. */
  const fromFolders = (paths: string[]) => {
    const [first] = paths;
    if (!first) return;
    const as = projectNameFromFolder(first);
    void working(l10n.spaceSetup.looking(leaf(first)), async (still) => {
      let next = EMPTY;
      for (const path of paths) next = (await addToSpaceDraft(as, next, path, () => undefined)) ?? next;
      if (!still()) return;
      setPicked(paths);
      land("folder", as, next);
    });
  };
  /** Open folder: a repo, or a folder of repos, picked from anywhere. */
  const chooseFolders = () =>
    void pickFolders({ message: l10n.spaceSetup.chooseFoldersMessage, prompt: l10n.moveIn.prompt, many: true }).then(
      (paths) => paths.length > 0 && fromFolders(paths),
      (e: Error) => setRefused(e.message),
    );

  /** Clones [url] into the project's folder (made now, if it has none yet), as a row that shows it under way. */
  const startClone = (url: string, as: string) => {
    const link = url.trim();
    if (clonesNow.current.some((c) => c.url === link && !c.error)) return;
    const mine = visit.current;
    setClones((now) => [...now.filter((c) => c.url !== link), { url: link, name: nameFromLink(link) }]);
    void (async () => {
      try {
        const home = await spaceDraftRoot(as, latest.current);
        if (visit.current !== mine) return;
        if (!latest.current.root) setDraft({ ...latest.current, root: home });
        const path = await cloneRepo({ root: home }, link);
        if (visit.current !== mine) return;
        setDraft(clonedIntoSpaceDraft(latest.current, home, path));
        setCloned((now) => [...now, path]);
        setClones((now) => now.filter((c) => c.url !== link));
      } catch (e) {
        if (visit.current === mine) setClones((now) => now.map((c) => (c.url === link ? { ...c, error: (e as Error).message } : c)));
      }
    })();
  };
  /** Clone repo: straight on to the confirm screen, named after the repo, the clone under way in its row. */
  const fromLink = (url: string) => {
    if (!isRepoLink(url) || busy) return;
    const as = projectNameFromLink(url);
    land("link", as);
    startClone(url, as);
  };
  /** Clone another, on the confirm screen. */
  const cloneAnother = (url: string) => isRepoLink(url) && startClone(url, named);

  /** Described in the composer: named by the quick model (its first name), else from the words, then on to the confirm screen. */
  const fromIdea = (start: IdeaStart) =>
    void working(l10n.spaceSetup.naming, async (still) => {
      const quick = suggestProjectNames(start.brief, start.tuning?.provider);
      const late = new Promise<string[]>((done) => setTimeout(() => done([]), NAMING_MS));
      const [first] = await Promise.race([quick, late]);
      if (!still()) return;
      setIdea(start);
      land("idea", first?.trim() || projectNameOf(start.brief));
    });

  /** Start blank: nothing to fill in. */
  const blank = () => land("blank", l10n.spaceSetup.untitledProject);

  /** Runs [work] on the draft on the confirm screen; a refusal is shown and the draft kept. */
  const onDraft = (say: string, work: () => Promise<SpaceDraft | undefined>) => {
    if (busy) return;
    const mine = visit.current;
    setRefused(null);
    setBusy(say);
    work()
      .then((next) => next && visit.current === mine && setDraft(next))
      .catch((e: Error) => visit.current === mine && setRefused(e.message))
      .finally(() => visit.current === mine && setBusy(null));
  };
  const addFolders = (paths: string[]) =>
    onDraft(l10n.moveIn.choosing, async () => {
      let next = latest.current;
      for (const path of paths) next = (await addToSpaceDraft(named, next, path, setBusy)) ?? next;
      return next;
    });
  /** Add folder, on the confirm screen: one picked from anywhere. */
  const addFolder = () => onDraft(l10n.moveIn.choosing, () => addToSpaceDraft(named, latest.current, null, setBusy));

  const toggle = (path: string, chosen: boolean) => setDraft({ ...latest.current, repos: latest.current.repos.map((r) => (r.path === path ? { ...r, chosen } : r)) });
  const setAll = (chosen: boolean) => setDraft({ ...latest.current, repos: latest.current.repos.map((r) => ({ ...r, chosen })) });
  const dismissClone = (url: string) => setClones((now) => now.filter((c) => c.url !== url));

  const chosen = draft.repos.filter((r) => r.chosen);
  const cloning = clones.some((c) => !c.error);
  const canCreate = route !== null && !creating && !busy && !cloning && !(draft.repos.length > 0 && chosen.length === 0);

  /** Creates the project: a described one starts on its coordinator; the rest open on their board. */
  const create = () => {
    if (!canCreate || !route) return;
    setCreating(true);
    setRefused(null);
    const made = route === "idea" && idea ? startNewProject({ tuning: idea.tuning, layout: idea.layout, name: named }) : openSpaceDraft(named, latest.current, null);
    made.then(
      () => options.onOpened?.(),
      (e: Error) => (setRefused(e.message), setCreating(false)),
    );
  };

  /** Where it lives: its folder once it has one, else where one named after it will be made. */
  const where = draft.root ? tildePath(draft.root) : root ? tildePath(joined(root.root, spaceFolderName(named))) : null;
  const stays = route === "folder" && draft.root !== null && picked.includes(draft.root);

  // A folder can be dropped anywhere, and a repo link dropped or pasted: on the first screen they start the project, on the confirm screen they join it.
  const adds = route !== null && route !== "idea";
  const dropTarget = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(true)),
    onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e: DragEvent) => {
      // A file dropped on the composer is an attachment there, not a folder for the project.
      if (route === null && (e.target as HTMLElement).closest("[data-composer]")) return setOver(false);
      e.preventDefault();
      setOver(false);
      const paths = [...e.dataTransfer.files].map(droppedPath).filter(Boolean);
      const text = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
      if (paths.length > 0) return route === null ? fromFolders(paths) : adds && addFolders(paths);
      if (isRepoLink(text)) return route === null ? fromLink(text) : adds && cloneAnother(text);
    },
  };
  useEffect(() => {
    if (route === "idea" || creating) return;
    const paste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      const text = event.clipboardData?.getData("text") ?? "";
      if (!isRepoLink(text)) return;
      if (route === null) fromLink(text);
      else cloneAnother(text);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  return {
    route,
    name,
    setName,
    named,
    fallback,
    idea,
    draft,
    chosen,
    clones,
    cloned,
    cloning,
    where,
    stays,
    busy,
    refused,
    over,
    creating,
    canCreate,
    pasteKey: machine?.platform === "darwin" ? "⌘V" : "Ctrl+V",
    chooseFolders,
    fromFolders,
    fromLink,
    fromIdea,
    blank,
    back,
    addFolder,
    cloneAnother,
    dismissClone,
    toggle,
    setAll,
    create,
    dropTarget,
  };
}
