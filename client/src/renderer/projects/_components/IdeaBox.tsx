import { Folder, Paperclip } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent } from "react";

import { FileChips } from "../../chat/_components/FileChips.tsx";
import { StashMenu } from "../../chat/_components/StashMenu.tsx";
import { extensionOf } from "../../chat/_lib/attachments.ts";
import { stashDraft, takeStashed, useStash } from "../../chat/_lib/stash.ts";
import { l10n } from "../../l10n.ts";
import { AccessChip } from "../../providers/AccessPicker.tsx";
import { ModelPicker } from "../../providers/ModelPicker.tsx";
import { ask, attachToIdea, fileOnDisk, getState, hasAttempts, makeProject, pickFiles, preflightRemoteThread, type RepoLayout, setIdea, setSpaceDefaultEnvironment, startFirstThread, startThread, useStore, type CheckoutMode } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note, Refusal, Spacer } from "../../ui/Text.tsx";
import { HINT_FOCUS_IDLE, hintFocus } from "../_lib/hintFocus.ts";
import type { Tuning, TuningPick } from "../../providers/providers.ts";
import { useHubTuning } from "../_lib/hubTuning.ts";
import { candidates, completed, mentionAt, mentionEndingAt, mentionSpans, newFolderName, without, type Mention } from "../../lib/mention.ts";
import { chordLabel, triggered, useBindings } from "../../lib/keybindings.ts";
import { leaf } from "../../lib/paths.ts";
import type { StashedPrompt } from "../../../shared/bridge.ts";
import { MentionList } from "../../ui/MentionList.tsx";
import { insertDictated, useDictationSession } from "../../voice/dictation.ts";
import { DictationButton } from "../../voice/DictationButton.tsx";
import { CheckoutPicker } from "./CheckoutPicker.tsx";
import { asksToCoordinate, CoordinateChip } from "./CoordinateChip.tsx";
import { LayoutPicker } from "./LayoutPicker.tsx";
import { EnvironmentPicker } from "./EnvironmentPicker.tsx";
import { PluginChip } from "./PluginChip.tsx";
import styles from "./IdeaBox.module.scss";
import { RepoTags, type RemoteRepos } from "./RepoTags.tsx";
import { useRemoteRepoStates } from "./useRemoteRepoStates.ts";
import { useIdeaSkills } from "./IdeaSkills.tsx";

/** The box stops growing here and scrolls instead. */
const MAX_HEIGHT = 240;
/** The mention list's width at most, hung at the `@`. */
const LIST_WIDTH = 360;
/** The empty box's hints are typed a letter at a time, held, then erased; the stylesheet animates it with these. */
const TYPE_MS = 45;
const HOLD_MS = 1800;
const ERASE_MS = 20;
/** How long a hint of [length] letters takes from its first letter to its last one gone. */
const hintMs = (length: number) => length * TYPE_MS + HOLD_MS + length * ERASE_MS;

/**
 * Where a thread begins: say what to build, tag the repos it is for, and
 * press Enter; there is no Start button. Typing `@` lists the workspace's
 * folders under the `@`, as most mention lists hang; a picked one stays in the
 * text as `@folder`, drawn as a folder tag, and becomes a chip under the box.
 * An `@name` no folder has offers to make it: Enter creates the project and tags it.
 * The tags are the thread's repos, cut as worktrees or used as the main
 * checkout as the checkout chip says; untagged, it starts on no project and
 * its agent asks before it makes or adds one. Enter starts and Shift+Enter
 * breaks the line. Files dragged onto the box, pasted into it or picked with
 * the paperclip sit as chips over the text and go with the first turn.
 */
export function IdeaBox(props: {
  folders: string[];
  modSpace?: boolean;
  /** The Threads home's box: a plain chat with no project, so no `@`, checkout or computer choice. It still orchestrates and makes plugins. */
  projectless?: boolean;
  /**
   * The project has no code and no threads: the box asks what to build, and its request starts a
   * coordinator that makes the repos (`startFirstThread`), unless Coordinate is turned off.
   */
  firstRequest?: boolean;
}) {
  // The Mod Space only makes mods: no `@` of repos, no checkout, computer, Coordinate or Plugin choice.
  const modSpace = props.modSpace === true;
  const projectless = props.projectless === true;
  const noRepos = modSpace || projectless;
  const [layout, setLayout] = useState<RepoLayout>("repos");
  const idea = useStore((s) => s.idea);
  const providers = useStore((s) => s.providers);
  const [tuning, pickHubTuning] = useHubTuning(providers);
  // try1: the other models the task is also tried on, each a thread of its own; the pick is the first.
  const [also, setAlso] = useState<Tuning[]>([]);
  const attemptsServed = useStore(hasAttempts);
  // The pick moved onto a model also tried leaves it one attempt, not two.
  const pickTuning = (pick: TuningPick) => {
    pickHubTuning(pick);
    if (pick.provider || pick.model) setAlso((was) => was.filter((t) => !(t.provider === (pick.provider ?? tuning?.provider) && t.model === (pick.model ?? tuning?.model))));
  };
  // Every new box starts on a worktree; Main checkout is a choice made for the one thread.
  const [checkout, setCheckout] = useState<CheckoutMode>("worktree");
  const [mention, setMention] = useState<Mention | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [starting, setStarting] = useState(false);
  /** The folder an `@` is making, until it is made and tagged. */
  const [creating, setCreating] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  // Follows the words ("coordinate 6 threads…") until the chip is clicked.
  const [coordinateSet, setCoordinate] = useState<boolean | null>(null);
  const coordinate = !modSpace && (coordinateSet ?? (props.firstRequest === true || asksToCoordinate(idea.text)));
  // A plugin or theme only when the chip is clicked: the words never turn it on. In the Mod Space, always.
  const [pluginSet, setPlugin] = useState<boolean | null>(null);
  const makesPlugin = modSpace || (pluginSet ?? false);
  /** This request sets the project up: its coordinator makes the repos. */
  const setsUp = props.firstRequest === true && coordinate && !makesPlugin;
  // Repos tagged in another space are not carried into the Mod Space's request.
  useEffect(() => {
    if (noRepos && idea.repos.length > 0) setIdea({ repos: [] });
  }, [noRepos, idea.repos.length]);
  const area = useRef<HTMLTextAreaElement>(null);
  /** The text drawn again under the textarea, with the tagged repos as tags. */
  const mirror = useRef<HTMLDivElement>(null);
  /** Where the caret goes once a mention has been completed or text dictated. */
  const caret = useRef<number | null>(null);
  /** The spot in the mirror where the `@` being typed starts. */
  const anchor = useRef<HTMLSpanElement>(null);
  const [listAt, setListAt] = useState<{ left: number; top: number; width: number } | null>(null);
  // `$` and a leading `/` list the skills the thread will have.
  const skills = useIdeaSkills(idea.repos, tuning?.provider, idea.text, (text, at) => ((caret.current = at), setIdea({ text })));

  // Focused by the operator, the box drops its hint (unmounted, so no animation or timer runs) and is plainly
  // ready to type in; it comes back on blur. Not when the box focuses itself as it opens, below.
  const [focus, onFocusEvent] = useReducer(hintFocus, HINT_FOCUS_IDLE);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    onFocusEvent({ kind: "auto", already: document.activeElement === el });
    el.focus();
  }, [idea.focus]);

  // The empty box's hint moves on once the stylesheet has typed and erased it, unless the operator asks for less motion.
  const [hint, setHint] = useState(0);
  const empty = idea.text === "";
  const hinting = empty && !focus.engaged;
  // Each hint `@`s one of the space's folders, in turn, then gives an example request.
  // The Mod Space's hints are mods, and the Threads home's plain asks, with no `@`.
  const hintTag = noRepos || setsUp ? "" : `@${props.folders.length > 0 ? leaf(props.folders[hint % props.folders.length]!) : l10n.ideaHintFolder}`;
  const hintText = setsUp
    ? l10n.spaceSetup.composerHints[hint % l10n.spaceSetup.composerHints.length]!
    : modSpace
      ? l10n.modSpaceIdeaHints[hint % l10n.modSpaceIdeaHints.length]!
      : projectless
        ? l10n.projectless.ideaHints[hint % l10n.projectless.ideaHints.length]!
        : `${hintTag} ${l10n.ideaHints[hint % l10n.ideaHints.length]}`;
  useEffect(() => {
    if (!hinting || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setTimeout(() => setHint((n) => n + 1), hintMs(hintText.length));
    return () => clearTimeout(timer);
  }, [hinting, hintText]);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    if (mirror.current) mirror.current.scrollTop = el.scrollTop;
    if (caret.current !== null) {
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [idea.text]);

  // The list hangs under the `@` being typed, kept inside the box's width.
  useLayoutEffect(() => {
    const mark = anchor.current;
    const box = mirror.current;
    if (!mention || !mark || !box) return setListAt(null);
    const line = parseFloat(getComputedStyle(box).lineHeight) || 24;
    const width = Math.min(LIST_WIDTH, box.clientWidth);
    setListAt({
      left: Math.max(0, Math.min(mark.offsetLeft - 8, box.clientWidth - width)),
      top: mark.offsetTop - box.scrollTop + line + 4,
      width,
    });
  }, [mention, idea.text]);

  /** [text] for the mirror, each tagged repo's `@name` as a folder tag. */
  const drawn = (text: string, key: string) =>
    mentionSpans(text, idea.repos.map(leaf)).map((span, i) =>
      span.mention ? (
        // The `@` keeps its width, so the letters stay under the textarea's, and a folder is drawn over it.
        <mark key={`${key}${i}`} className={styles.tag}>
          <span className={styles.at}>
            @<Folder size={11} />
          </span>
          {span.text.slice(1)}
        </mark>
      ) : (
        span.text
      ),
    );

  const offered = mention ? candidates(props.folders, idea.repos, mention.query) : [];
  /** A name no folder has yet: the list's last row offers to make it. */
  const creatable = mention && creating === null ? newFolderName(props.folders, mention.query) : null;
  const rows = offered.length + (creatable ? 1 : 0);

  const type = (text: string, at: number) => {
    setIdea({ text });
    setMention(noRepos ? null : mentionAt(text, at));
    setHighlight(0);
    skills.typed(text, at);
  };

  /**
   * Tags [folder] and completes the `@word` at [at] to its name. Read from the
   * store, not this render, as a folder being made lands after more typing;
   * then the `@word` is completed only if it is still there.
   */
  const tag = (folder: string, at = mention) => {
    if (!at) return;
    const now = getState().idea;
    const repos = now.repos.includes(folder) ? now.repos : [...now.repos, folder];
    if (now.text.slice(at.start, at.end).toLowerCase() === `@${at.query}`) {
      const next = completed(now.text, at, leaf(folder));
      caret.current = next.caret;
      setIdea({ text: next.text, repos });
    } else setIdea({ repos });
    setMention(null);
  };

  /** Makes the `@word`'s folder as a new project of the space (made, linked, git initialised), then tags it. */
  const create = () => {
    const at = mention;
    if (!at || !creatable) return;
    setCreating(creatable);
    setRefused(null);
    setMention(null);
    makeProject(creatable).then(
      (path) => (setCreating(null), tag(path, at)),
      (e: Error) => (setCreating(null), setRefused(e.message)),
    );
  };

  const dictation = useDictationSession();
  /** The transcript lands at the caret; the tagged repos are left as they are. */
  const dictated = (transcript: string) => {
    const el = area.current;
    const at = insertDictated(idea.text, el?.selectionStart ?? idea.text.length, el?.selectionEnd ?? idea.text.length, transcript);
    caret.current = at.caret;
    setIdea({ text: at.text });
    el?.focus();
  };

  const attachAll = async (list: File[]) => {
    const paths = await Promise.all(list.map((file) => fileOnDisk(file, extensionOf(file.type))));
    attachToIdea(paths.filter((path): path is string => path !== null));
  };

  const browse = async () => {
    attachToIdea(await pickFiles({ message: l10n.attachFilesMessage, prompt: l10n.attachFilesPrompt }));
    area.current?.focus();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (pasted.length === 0) return;
    // The files are the paste; their names are not typed into the box as well.
    e.preventDefault();
    void attachAll(pasted);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragOver(true);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragOver(false);
    void attachAll([...e.dataTransfer.files]);
  };

  const environments = useStore((s) => s.environments);
  const workspaceDir = useStore((s) => s.workspaceDir);
  const spaceDefaultEnv = useStore((s) => (s.workspaceDir ? s.spaceEnvironmentDefaults[s.workspaceDir] ?? "local" : "local"));
  const cloneProgress = useStore((s) => s.cloneProgress);
  const [preflightIssue, setPreflightIssue] = useState<{
    hostName: string;
    reasons: string[];
    pushableFolder?: string;
  } | null>(null);
  const [pushing, setPushing] = useState(false);

  // A mod is built on this computer, where it is installed.
  const selectedEnv =
    !noRepos && spaceDefaultEnv !== "local" && environments.some((e) => e.id === spaceDefaultEnv)
      ? spaceDefaultEnv
      : "local";
  const selectedEnvObj = selectedEnv === "local" ? null : environments.find((e) => e.id === selectedEnv) ?? null;
  // A host that takes files (files1) is sent them with the first turn; an older one cannot have them.
  const filesStayHere = !!selectedEnvObj && !selectedEnvObj.capabilities?.includes("files1");
  const activeClone = selectedEnvObj
    ? Object.values(cloneProgress).find((p) => p.environmentId === selectedEnvObj.id)
    : undefined;

  const pickEnvironment = (envId: string) => {
    setPreflightIssue(null);
    if (workspaceDir) void setSpaceDefaultEnvironment(workspaceDir, envId);
  };

  // try1: several models start plain threads on this computer; a coordinator, a mod or another computer takes one.
  const canTryMany = attemptsServed && !noRepos && !coordinate && !makesPlugin && selectedEnv === "local";
  const triesMany = canTryMany && also.length > 0;
  // Not while a folder an `@` is making is still to be tagged.
  const canStart = idea.text.trim() !== "" && !starting && creating === null;
  const startOn = async (targetEnvId: string) => {
    if (!canStart) return;
    setStarting(true);
    setRefused(null);
    setPreflightIssue(null);
    // A leading `/skill` goes to the agent as `$skill`, which every CLI is handed in its own form.
    const first = skills.firstTurn(idea.text);
    if (first !== idea.text) setIdea({ text: first });
    if (targetEnvId !== "local" && workspaceDir && idea.repos.length > 0) {
      try {
        const pf = await preflightRemoteThread(workspaceDir, idea.repos);
        if (!pf.ok) {
          const hostName = environments.find((e) => e.id === targetEnvId)?.name ?? "Remote host";
          const bad = pf.repos.filter((r) => r.status !== "ok");
          const reasons = bad.map((r) => {
            if (r.status === "no_remote") return l10n.environments.preflightNoRemote(r.name);
            if (r.status === "branch_not_on_remote") return l10n.environments.preflightBranchNotOnRemote(r.name, r.baseBranch ?? "main");
            return l10n.environments.preflightUnpushed(r.name, r.baseBranch ?? "main", r.aheadCount ?? 1);
          });
          const pushable = bad.find((r) => r.status === "unpushed_commits" || r.status === "branch_not_on_remote");
          setPreflightIssue({ hostName, reasons, pushableFolder: pushable?.folder });
          setStarting(false);
          return;
        }
      } catch (e) {
        setRefused((e as Error).message);
        setStarting(false);
        return;
      }
    }
    // Another computer has no new project to set up: there it is a coordinator as any other.
    const begun =
      setsUp && targetEnvId === "local"
        ? startFirstThread({ checkout, tuning, layout })
        : startThread({ checkout, tuning, coordinator: coordinate, plugin: makesPlugin, environmentId: targetEnvId, also: triesMany ? also : undefined });
    begun.then(
      () => (setStarting(false), setCoordinate(null), setPlugin(null), setAlso([])),
      (e: Error) => (setRefused(e.message), setStarting(false)),
    );
  };
  const start = () => void startOn(selectedEnv);

  const stashed = useStash();
  const [stashRequests, setStashRequests] = useState(0);
  const stashing = useRef(false);
  const stashChord = chordLabel(useBindings().chords.stashPrompt, useStore((s) => s.machine?.platform));
  const canStash = (idea.text.trim() !== "" || idea.files.length > 0) && !starting && creating === null;

  /** Sets the box's words, files and tagged repos aside, as `Composer`'s stash does. False when it was not. */
  const stash = async (): Promise<boolean> => {
    if (!canStash || stashing.current) return false;
    stashing.current = true;
    try {
      const { text, files, repos } = idea;
      if (!(await stashDraft({ text, files, quotes: [], refs: [], repos, workspaceDir: workspaceDir ?? undefined }))) return false;
      // What was typed or attached while it was written stays.
      const now = getState().idea;
      if (now.text === text) setIdea({ text: "", repos: now.repos.filter((repo) => !repos.includes(repo)) });
      setIdea({ files: now.files.filter((path) => !files.includes(path)) });
      setMention(null);
      skills.close();
      return true;
    } finally {
      stashing.current = false;
    }
  };

  /** Why this box cannot hold all of [prompt], so it stays in the stash. */
  const refuses = (prompt: StashedPrompt): string | null => {
    if (prompt.files.length > 0 && filesStayHere) return l10n.stash.noFiles;
    if (prompt.quotes.length > 0) return l10n.stash.noQuotes;
    return prompt.refs.length > 0 ? l10n.stash.noThreads : null;
  };

  /** Puts [prompt] in the box: what the box held is stashed first, and [prompt] leaves the stash last. */
  const restore = async (prompt: StashedPrompt) => {
    if (refuses(prompt) !== null || (canStash && !(await stash()))) return;
    const now = getState().idea;
    const text = now.text ? `${now.text}\n${prompt.text}` : prompt.text;
    const repos = noRepos ? [] : (prompt.repos ?? []).filter((repo) => props.folders.includes(repo) && !now.repos.includes(repo));
    caret.current = text.length;
    setIdea({ text, repos: [...now.repos, ...repos] });
    attachToIdea(prompt.files);
    area.current?.focus();
    await takeStashed(prompt);
  };

  const pushAndRetry = async () => {
    if (!preflightIssue?.pushableFolder) return;
    setPushing(true);
    setRefused(null);
    try {
      await ask({ type: "gitWrite", dir: preflightIssue.pushableFolder, op: "push" }, "gitWritten", "local");
      setPushing(false);
      await startOn(selectedEnv);
    } catch (e) {
      setPushing(false);
      setRefused((e as Error).message);
    }
  };

  // Run on another computer, each repo says what it comes to there as it is picked, and one it cannot get offers a push.
  const checked = useMemo(() => [...new Set([...props.folders, ...idea.repos])], [props.folders, idea.repos]);
  const hostRepos = useRemoteRepoStates(selectedEnvObj?.id ?? null, checked);
  const [pushingRepo, setPushingRepo] = useState<string | null>(null);
  const pushRepo = (folder: string) => {
    setPushingRepo(folder);
    setRefused(null);
    ask({ type: "gitWrite", dir: folder, op: "push" }, "gitWritten", "local")
      .then(() => setPreflightIssue(null))
      .catch((e: Error) => setRefused(e.message))
      .finally(() => (setPushingRepo(null), hostRepos.refresh()));
  };
  const remoteRepos: RemoteRepos | undefined = selectedEnvObj
    ? { host: selectedEnvObj.name, states: hostRepos.states, checking: hostRepos.checking, onPush: pushRepo, pushing: pushingRepo }
    : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!e.nativeEvent.isComposing && triggered("stashPrompt", e)) {
      e.preventDefault();
      if (canStash) return void stash();
      // One comes straight back; of several, or one this box cannot take, the list says which.
      if (stashed.length === 1 && refuses(stashed[0]!) === null) return void restore(stashed[0]!);
      return setStashRequests((n) => n + 1);
    }
    if (skills.onKeyDown(e)) return;
    if (mention) {
      if (e.key === "Escape") return setMention(null);
      if (rows > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        return setHighlight((highlight + (e.key === "ArrowDown" ? 1 : -1) + rows) % rows);
      }
      const at = offered[highlight];
      if (at && (e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
        e.preventDefault();
        return tag(at);
      }
      // Enter on the last row makes the folder; Tab never does, as it only completes.
      if (!at && creatable && e.key === "Enter" && !e.nativeEvent.isComposing) {
        e.preventDefault();
        return create();
      }
    }
    // Backspace at or inside a tag takes it whole, and untags its repo, as with a chip.
    const el = e.currentTarget;
    if (e.key === "Backspace" && !e.altKey && !e.metaKey && el.selectionStart === el.selectionEnd) {
      const names = idea.repos.map(leaf);
      const hit = mentionEndingAt(idea.text, el.selectionStart, names);
      if (hit) {
        e.preventDefault();
        const name = idea.text.slice(hit.start + 1, hit.end).toLowerCase();
        const next = without(idea.text, { ...hit, query: "" });
        caret.current = next.caret;
        setIdea({ text: next.text, repos: idea.repos.filter((r) => leaf(r).toLowerCase() !== name) });
        return;
      }
    }
    // Enter while an input method is composing picks a candidate; it does not start.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      start();
    }
  };

  return (
    <div className={styles.idea}>
      <div className={styles.box} data-drag-over={dragOver} onDragOver={onDragOver} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
        {idea.files.length > 0 && (
          <div className={styles.files}>
            <FileChips files={idea.files} onRemove={(index) => setIdea({ files: idea.files.filter((_, i) => i !== index) })} />
          </div>
        )}
        <div className={styles.field}>
          {/* Behind the textarea, which draws only the caret and selection over it. A
              trailing newline gets a space, so the mirror ends on the same line. */}
          <div ref={mirror} className={styles.mirror} aria-hidden="true">
            {/* Cut at the `@` being typed, where an empty span marks the spot the list hangs from. */}
            {drawn(idea.text.slice(0, mention?.start ?? idea.text.length), "a")}
            {mention && <span ref={anchor} />}
            {mention && drawn(idea.text.slice(mention.start), "b")}
            {idea.text.endsWith("\n") && " "}
            {/* The placeholder, drawn here so the stylesheet can type each hint a letter at a time. */}
            {hinting && (
              <span
                key={hint}
                className={styles.hint}
                style={{ "--n": hintText.length, "--type": `${TYPE_MS}ms`, "--hold": `${HOLD_MS}ms`, "--erase": `${ERASE_MS}ms` } as CSSProperties}
              >
                {[...hintText].map((letter, i) => (
                  <span key={i} className={i < hintTag.length ? styles.hintTag : undefined} style={{ "--i": i } as CSSProperties}>
                    {letter}
                  </span>
                ))}
              </span>
            )}
          </div>
          <textarea
            ref={area}
            className={styles.input}
            rows={2}
            aria-label={setsUp ? l10n.spaceSetup.composerLabel : modSpace ? l10n.modSpaceIdeaHint : projectless ? l10n.projectless.ideaHint : l10n.ideaHint}
            // Blank, only so the stylesheet can tell an empty box by `:placeholder-shown`.
            placeholder=" "
            value={idea.text}
            data-action="idea"
            onChange={(e) => type(e.target.value, e.target.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onScroll={(e) => mirror.current && (mirror.current.scrollTop = e.currentTarget.scrollTop)}
            onPointerDown={() => onFocusEvent({ kind: "pointer" })}
            onFocus={() => onFocusEvent({ kind: "focus" })}
            onBlur={() => (setMention(null), skills.close(), onFocusEvent({ kind: "blur", windowLeft: !document.hasFocus() }))}
          />
          {mention && (
            <MentionList
              at={listAt ?? undefined}
              folders={offered}
              highlight={highlight}
              none={l10n.ideaNoFolders}
              create={creatable ? { name: creatable, label: l10n.ideaCreateFolder, hint: l10n.ideaCreateFolderHint, onCreate: create } : undefined}
              onHighlight={setHighlight}
              onPick={(folder) => tag(folder)}
            />
          )}
          {skills.list}
        </div>
        <div className={styles.foot}>
          <IconButton
            title={filesStayHere ? l10n.environments.localOnlyAction(l10n.environments.thisComputer) : l10n.attachFiles}
            disabled={filesStayHere}
            data-action="attach"
            onClick={() => void browse()}
          >
            <Paperclip size={16} />
          </IconButton>
          <StashMenu
            atStart
            prompts={stashed}
            canStash={canStash}
            chord={stashChord}
            refuses={refuses}
            onStash={() => void stash().then(() => area.current?.focus())}
            onRestore={(prompt) => void restore(prompt)}
            onRemove={(prompt) => window.commandslate.unstashPrompt(prompt.id, true)}
            openRequests={stashRequests}
          />
          <DictationButton session={dictation} onTranscript={dictated} />
          {/* A new project's code layout sits in the box's own bar, beside the paperclip and the mic. */}
          {setsUp && <LayoutPicker layout={layout} onChange={setLayout} />}
          {activeClone && selectedEnvObj && (
            <Note>
              {activeClone.phase === "fetching"
                ? l10n.environments.fetchingProgress(activeClone.repo, selectedEnvObj.name)
                : l10n.environments.cloningProgress(activeClone.repo, selectedEnvObj.name, activeClone.percent)}
            </Note>
          )}
          {creating && <Note>{l10n.ideaCreatingFolder(creating)}</Note>}
          {starting && !activeClone && <Note>{setsUp ? l10n.spaceSetup.composerStarting : l10n.ideaStarting}</Note>}
          <Spacer />
          {/* The workspace's tool approval, the same one the model picker's foot holds. */}
          <AccessChip />
          <ModelPicker access tuning={tuning} onPick={pickTuning} also={also} onAlso={canTryMany ? setAlso : undefined} />
        </div>
        {/* On its own line, so a long reason (git's own words from another computer) is read whole. */}
        {refused && (
          <div className={styles.foot} data-refusal>
            <Refusal>{refused}</Refusal>
          </div>
        )}
        {preflightIssue && (
          <div className={styles.foot} data-preflight-refusal>
            <Refusal>
              {`${l10n.environments.preflightHeading(preflightIssue.hostName)}: ${preflightIssue.reasons.join(" ")}`}
            </Refusal>
            <Spacer />
            {preflightIssue.pushableFolder && (
              <Button disabled={pushing} onClick={() => void pushAndRetry()}>
                {l10n.environments.pushFirst}
              </Button>
            )}
            <Button
              onClick={() => {
                pickEnvironment("local");
                void startOn("local");
              }}
            >
              {l10n.environments.runHereInstead}
            </Button>
          </div>
        )}
      </div>
      {projectless && (
        <div className={styles.where}>
          <CoordinateChip on={coordinate} onChange={setCoordinate} />
          <PluginChip on={makesPlugin} onChange={setPlugin} />
        </div>
      )}
      {!noRepos && (
        <div className={styles.where}>
          {/* Untagged there is nothing to check out; the first tag brings it. */}
          {/* Tried on several models, each attempt gets a worktree of its own: there is no checkout to choose. */}
          {idea.repos.length > 0 && !triesMany && <CheckoutPicker mode={checkout} onChange={setCheckout} />}
          <EnvironmentPicker environments={environments} selected={selectedEnv} onChange={pickEnvironment} />
          {/* Shown in an empty space too: the coordinator asks for the projects' names and makes them. */}
          <CoordinateChip on={coordinate} onChange={setCoordinate} />
          <PluginChip on={makesPlugin} onChange={setPlugin} />
          {!props.firstRequest && <RepoTags tagged={idea.repos} folders={props.folders} onChange={(repos) => setIdea({ repos })} remote={remoteRepos} />}
        </div>
      )}
    </div>
  );
}
