// A new space as it is set up, for the first run's steps and New space's
// dialog alike: its name and icon, where its folder will be, and the repos
// gathered for it. Nothing is saved until it is opened. New space starts
// from folders with no name asked: the first folder names it.
import { useEffect, useRef, useState, type DragEvent } from "react";

import type { WorkspacesRootReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { samePath } from "../../lib/paths.ts";
import { riskyFolderWarning } from "../../lib/riskyFolder.ts";
import {
  addToSpaceDraft,
  clonedIntoSpaceDraft,
  droppedPath,
  openSpaceDraft,
  pickFiles,
  pickFolders,
  projectNameFromFolder,
  setWorkspacesRoot,
  spaceDraftRoot,
  spaceFolderName,
  startSpaceDraft,
  tildePath,
  useStore,
  workspacesRoot,
  type Say,
  type SpaceDraft,
} from "../../store.ts";
import { useIconsKept } from "../../workspaces/_lib/icon.ts";
import { isRepoLink } from "../../workspaces/_components/CloneDialog.tsx";

export type SetupStep = 1 | 2 | 3;

const EMPTY: SpaceDraft = { root: null, repos: [] };

/** [base] and [name] joined with the separator [base] already uses. */
const joined = (base: string, name: string) => {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.replace(/[\\/]+$/, "") + sep + name;
};

export function useSpaceSetup(options: { onOpened?: () => void } = {}) {
  const machine = useStore((s) => s.machine);
  const spaces = useStore((s) => s.workspaces);
  const iconsKept = useIconsKept();
  const [step, setStep] = useState<SetupStep>(1);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  /** The workspaces folder: undefined while it is read, null when it could not be. */
  const [root, setRoot] = useState<WorkspacesRootReply | null | undefined>(undefined);
  const [draft, setDraftState] = useState<SpaceDraft>(EMPTY);
  // The latest draft for work that awaits, and the folder name it was started for.
  const latest = useRef(draft);
  const startedFor = useRef<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [cloning, setCloning] = useState<{ root: string; url: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const named = name.trim();

  const setDraft = (next: SpaceDraft) => {
    latest.current = next;
    setDraftState(next);
  };

  const readRoot = () => workspacesRoot(false).then(setRoot, () => setRoot(null));
  // Read again whenever the window comes back, so a folder made meanwhile is seen.
  useEffect(() => {
    void readRoot();
    const again = () => void readRoot();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  /** Where the space's folder will be, as step 1 says it. */
  const where = (() => {
    if (!root) return null;
    if (!named) return l10n.spaceSetup.livesIn(tildePath(root.root));
    const folder = spaceFolderName(named);
    const path = tildePath(joined(root.root, folder));
    const there = root.folders.find((f) => f.name.toLowerCase() === folder);
    const taken = there && spaces.some((w) => w.root && samePath(w.root, there.path));
    return there && !taken ? l10n.spaceSetup.takesFolder(path) : l10n.spaceSetup.livesIn(path);
  })();
  const risky = root ? riskyFolderWarning(root.root, machine?.platform, machine?.home) : null;

  const changeFolder = async () => {
    const [path] = await pickFolders({ message: l10n.spaceSetup.chooseRoot, prompt: l10n.spaceSetup.useAsRoot, startIn: root?.root });
    if (!path) return;
    await setWorkspacesRoot(path).catch((e: Error) => setRefused(e.message));
    startedFor.current = null;
    void readRoot();
  };

  const chooseIcon = () => {
    void pickFiles({ message: l10n.wsIconChooseMessage, prompt: l10n.wsIconChoosePrompt }).then(([path]) => path && setIcon(path));
  };

  /** On to the repos: what is in the space's folder already, read once per name. */
  const toRepos = () => {
    if (!named) return;
    setStep(2);
    const folder = spaceFolderName(named);
    if (startedFor.current === folder) return;
    startedFor.current = folder;
    setDraft(EMPTY);
    setRefused(null);
    setBusy(l10n.spaceSetup.reading);
    startSpaceDraft(named)
      .then(setDraft, (e: Error) => setRefused(e.message))
      .finally(() => setBusy(null));
  };

  /** Runs [work] on the draft, saying each step; a refusal is shown and the draft kept. */
  const run = (first: string, work: (say: Say) => Promise<SpaceDraft | undefined>) => {
    if (busy) return;
    setRefused(null);
    setBusy(first);
    work(setBusy)
      .then((next) => next && setDraft(next))
      .catch((e: Error) => setRefused(e.message))
      .finally(() => setBusy(null));
  };

  const chooseFolder = () => run(l10n.moveIn.choosing, (say) => addToSpaceDraft(named, latest.current, null, say));

  /** Starts the space from [paths], on the repos step: named as typed, else after the first. */
  const startFromFolders = (paths: string[]) => {
    const [first] = paths;
    if (!first || busy) return;
    const derived = named || projectNameFromFolder(first);
    setName(derived);
    setStep(2);
    startedFor.current = spaceFolderName(derived);
    setDraft(EMPTY);
    run(l10n.moveIn.choosing, async (say) => {
      for (const path of paths) setDraft((await addToSpaceDraft(derived, latest.current, path, say)) ?? latest.current);
      return latest.current;
    });
  };
  /** Folders picked from anywhere, a repo or a folder of repos each, for the caller to name the space after; none when cancelled. */
  const chooseFolders = (): Promise<string[]> => {
    setRefused(null);
    return pickFolders({ message: l10n.spaceSetup.chooseFoldersMessage, prompt: l10n.moveIn.prompt, many: true }).catch((e: Error) => (setRefused(e.message), []));
  };
  /** A repo link on the first step, or none to paste one: the space is named as typed, else after the repo, and the clone dialog opens for it. */
  const startFromLink = (url = "") => {
    const derived = named || projectNameFromFolder(url.trim().replace(/\.git$/, "").replace(/[\/]+$/, "")) || l10n.spaceSetup.untitled;
    setName(derived);
    setStep(2);
    startedFor.current = spaceFolderName(derived);
    setDraft(EMPTY);
    run(l10n.spaceSetup.reading, async () => {
      const home = await spaceDraftRoot(derived, EMPTY);
      setCloning({ root: home, url: url.trim() });
      return { root: home, repos: [] };
    });
  };
  const addFolders = (paths: string[]) =>
    run(l10n.moveIn.choosing, async (say) => {
      for (const path of paths) setDraft((await addToSpaceDraft(named, latest.current, path, say)) ?? latest.current);
      return latest.current;
    });
  /** The clone dialog, into the space's folder, made for it if it has none yet. */
  const clone = (url = "") =>
    run(l10n.spaceSetup.reading, async () => {
      const home = await spaceDraftRoot(named, latest.current);
      setCloning({ root: home, url });
      return { ...latest.current, root: home };
    });
  const cloned = (path: string) => cloning && setDraft(clonedIntoSpaceDraft(latest.current, cloning.root, path));
  const toggle = (path: string, chosen: boolean) => setDraft({ ...latest.current, repos: latest.current.repos.map((r) => (r.path === path ? { ...r, chosen } : r)) });
  /** Add later: none of the repos found, so the space opens empty. */
  const skipRepos = () => setDraft({ ...latest.current, repos: latest.current.repos.map((r) => ({ ...r, chosen: false })) });

  const open = (skip = false) => {
    if (opening) return;
    if (skip) skipRepos();
    setOpening(true);
    setRefused(null);
    openSpaceDraft(named, latest.current, iconsKept ? icon : null).then(
      () => options.onOpened?.(),
      (e: Error) => (setRefused(e.message), setOpening(false)),
    );
  };

  // A folder can be dropped anywhere, and a repo link dropped or pasted: on the first step they start the space.
  const dropTarget = {
    onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(true)),
    onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e: DragEvent) => {
      const paths = [...e.dataTransfer.files].map(droppedPath).filter(Boolean);
      const text = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
      // A file dropped on the first step's composer is an attachment there, not a folder for the space.
      if (step === 1 && (e.target as HTMLElement).closest("[data-composer]")) return setOver(false);
      e.preventDefault();
      setOver(false);
      if (paths.length > 0) return step === 1 ? startFromFolders(paths) : addFolders(paths);
      if (isRepoLink(text)) (step === 1 ? startFromLink(text) : clone(text.trim()));
    },
  };
  useEffect(() => {
    if (step !== 2 || cloning) return;
    const paste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      const text = event.clipboardData?.getData("text") ?? "";
      if (isRepoLink(text)) clone(text.trim());
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  return {
    step,
    setStep,
    name,
    setName,
    named,
    icon,
    setIcon,
    iconsKept,
    chooseIcon,
    where,
    risky,
    changeFolder,
    draft,
    chosen: draft.repos.filter((r) => r.chosen),
    busy,
    refused,
    over,
    pasteKey: machine?.platform === "darwin" ? "⌘V" : "Ctrl+V",
    toRepos,
    chooseFolder,
    chooseFolders,
    startFromFolders,
    startFromLink,
    clone,
    cloning,
    cloned,
    closeClone: () => setCloning(null),
    toggle,
    skipRepos,
    open,
    opening,
    dropTarget,
  };
}
