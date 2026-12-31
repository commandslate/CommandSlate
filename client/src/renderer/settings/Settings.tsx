// Settings: a slim bar with the title and close, a rail with the search at
// its top over the categories in their sections, and the picked one's
// settings beside it. A category is a
// row in CATEGORIES and a section component; a page made of several parts
// (Agents, Connections, Privacy & Diagnostics) composes them, and a
// deep link to `<page>#<part>` scrolls to one. Settings are read and written
// through the engine. A search shows the rows that answer it, with their
// controls, under the category each is in.
import { AudioLines, Bell, Bot, ChevronRight, Cpu, GitBranch, Info, KeyRound, Keyboard, Laptop, LayoutDashboard, Lock, MessageSquare, Palette, PanelLeft, Plug, Puzzle, RotateCcw, Search, Smartphone, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";

import { diagnostics } from "../diagnostics/diagnostics.ts";
import { l10n } from "../l10n.ts";
import { useLooks } from "../lib/looks.ts";
import { usePlugins } from "../plugins/_lib/plugins.ts";
import { ask, CAPABILITIES, loadSpaceSharing, reshareSpace, showSettings, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { Count } from "../ui/Count.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Refusal } from "../ui/Text.tsx";
import { AboutSection } from "./_components/AboutSection.tsx";
import { AgentsSection } from "./_components/AgentsSection.tsx";
import { ChatSection } from "./_components/ChatSection.tsx";
import { ConnectionsSection, ProvidersSection } from "./_components/ConnectionsSection.tsx";
import { EnvironmentsSection } from "./_components/EnvironmentsSection.tsx";
import { PhoneSection } from "./_components/PhoneGroup.tsx";
import { GeneralSection } from "./_components/GeneralSection.tsx";
import { GitSection } from "./_components/GitSection.tsx";
import { KeyboardSection } from "./_components/KeyboardSection.tsx";
import { PluginsSection } from "./_components/PluginsSection.tsx";
import { LocalModelsSection } from "./_components/LocalModelsSection.tsx";
import { NotificationsSection } from "./_components/NotificationsSection.tsx";
import { PrivacySection } from "./_components/PrivacySection.tsx";
import { SettingsSearchContext } from "./_components/SettingRow.tsx";
import { SidebarSection } from "./_components/SidebarSection.tsx";
import { TerminalSection } from "./_components/TerminalSection.tsx";
import { VoiceSection } from "./_components/VoiceSection.tsx";
import { changedAppKeys, changedWorkspaceKeys, matchesSearch, resetValues, searchWords, settingsTarget, type WorkspaceKey } from "./_lib/model.ts";
import { useSave } from "./_lib/useSave.ts";
import styles from "./Settings.module.scss";

const r = l10n.rail;
const p = l10n.prefs;

type Category = {
  id: string;
  name: string;
  /** The rail's heading this category sits under. */
  group: string;
  icon: LucideIcon;
  section: ComponentType;
  /** What its settings are called, for the search: every row's name is here, so a search finds the page a row is on. */
  words: string[];
  /** The app settings its Reset section puts back. */
  appKeys: string[];
  /** The open space's settings its Reset section puts back; any makes the page say some of it is saved with the space. */
  workspaceKeys: WorkspaceKey[];
};

const ALL_CATEGORIES: Category[] = [
  {
    id: "general",
    name: r.general,
    group: r.workbench,
    icon: Palette,
    section: GeneralSection,
    words: [
      l10n.settingsParts.appearance,
      l10n.theme,
      p.language,
      p.languageTitle,
      p.interfaceScale,
      "scale zoom size bigger larger smaller text font ui",
      p.themeScenesTitle,
      p.icons,
      p.iconPack,
      p.colorVision,
      p.darkMode,
      p.backdrop,
      p.backdropClarity,
      p.backdropTint,
      p.menuStyle,
      "interface general appearance theme dark light language colour color blind icons",
      "menu menus native system macos themed right click context dropdown popup",
      "scene motion transparency opacity see-through frost clear blur tint dim dark shade scrim overlay backdrop",
    ],
    appKeys: ["language", "interfaceScale", "themeId", "themeMode", "colorVision", "iconPack", "menuStyle", "backdropClarity", "backdropTint"],
    workspaceKeys: [],
  },
  {
    id: "sidebar",
    name: r.sidebar,
    group: r.workbench,
    icon: PanelLeft,
    section: SidebarSection,
    words: [
      p.sidebarViews,
      p.sidebarTeam,
      p.threadRows.title,
      p.threadRows.layout,
      p.threadRows.density,
      p.threadRows.fill,
      p.subThreadRows.title,
      p.subThreadRows.detail,
      ...Object.values(p.threadRows.parts),
      "sidebar thread list views pages plugins show hide",
      "thread row rows layout lines density compact customise customize background fill toned tone soft card cards",
    ],
    appKeys: ["sidebarRows", "hiddenPluginPages", "threadRows", "subThreadRows", "threadRowFill"],
    workspaceKeys: [],
  },
  {
    id: "notifications",
    name: r.notifications,
    group: r.workbench,
    icon: Bell,
    section: NotificationsSection,
    words: [l10n.settingsParts.notifications, l10n.watching.endAction, "notifications notify alert sound dock badge bounce pause watch monitor background wake"],
    appKeys: ["notifications"],
    workspaceKeys: ["watch_end_action"],
  },
  {
    id: "chat",
    name: r.chat,
    group: r.workbench,
    icon: MessageSquare,
    section: ChatSection,
    words: [
      p.chatToolSteps,
      p.chatFullWidth,
      l10n.keys.sendDuringReply,
      p.turnCard.title,
      p.chatDiffs.title,
      "tool steps work log collapsed expanded quiet",
      "wide width column narrow",
      "enter send reply queue steer",
      "changes card turn files changed view changes layout lines",
      "diff diffs edit line numbers wrap syntax highlight colour color hunk density customise customize",
    ],
    appKeys: ["chatToolSteps", "chatFullWidth", "sendDuringReply", "turnCard", "chatDiffs"],
    workspaceKeys: [],
  },
  {
    id: "terminal",
    name: r.terminal,
    group: r.workbench,
    icon: SquareTerminal,
    section: TerminalSection,
    words: [p.fontSize, p.terminalFont, p.terminalLigatures, p.cursorStyle, p.cursorBlink, p.agentRuns, p.closeAgentRuns, p.agentRunIdle, "font size cursor blink ligatures typeface dev server run idle stop quit"],
    appKeys: ["terminalFontSize", "terminalFontFamily", "terminalLigatures", "terminalCursorStyle", "terminalCursorBlink", "closeAgentRunsOnExit", "agentRunIdleMinutes"],
    workspaceKeys: [],
  },
  {
    id: "keyboard",
    name: r.keyboard,
    group: r.workbench,
    icon: Keyboard,
    section: KeyboardSection,
    words: ["shortcuts keys bindings chord hotkey"],
    appKeys: ["keyBindings"],
    workspaceKeys: [],
  },
  {
    id: "voice",
    name: r.voice,
    group: r.workbench,
    icon: AudioLines,
    section: VoiceSection,
    words: [l10n.voice.listen, l10n.voice.voice, l10n.voice.speakWith, l10n.voice.dictation, l10n.voice.microphone, l10n.voice.call.setup.title, l10n.voice.call.setup.enable, l10n.voice.call.setup.model, l10n.voice.call.setup.port, l10n.voice.call.setup.removeName, "voice call talk read aloud speech kokoro piper whisper dictation microphone mic tts rate speed engine"],
    appKeys: ["voiceEngine", "voiceId", "piperVoiceId", "voiceRate"],
    workspaceKeys: [],
  },
  {
    id: "agents",
    name: r.agents,
    group: r.work,
    icon: Bot,
    section: AgentsSection,
    words: [
      l10n.settingsParts.agents,
      l10n.settingsParts.threads,
      l10n.settingsParts.permissions,
      p.customPrompt,
      p.customPromptTitle,
      p.questions,
      p.questionsTitle,
      p.background,
      p.keepAgentsRunning,
      p.suspendQuiet,
      p.suspendAfter,
      p.hideClaudeAttribution,
      p.loadClaudeAiConnectors,
      p.slateAgent,
      l10n.shelf.settings,
      l10n.shelf.settingsMerged,
      l10n.shelf.settingsQuiet,
      l10n.settingsThreadNaming,
      l10n.settingsThreadNamerTitle,
      l10n.settingsPrText,
      l10n.settingsPrTextTitle,
      p.whileAway,
      p.unapprovedTools,
      p.preapprovedTools,
      p.preapprovedToolsTitle,
      p.trustedFolders,
      p.trustedFoldersTitle,
      "instructions system prompt attribution commits suspend sleep daemon background connectors claude.ai",
      "threads names pull request text",
      "permissions approve trust folders hooks tools away unattended",
    ],
    appKeys: ["sessionDaemon", "autoSuspend", "autoSuspendGraceMinutes", "hideClaudeAttribution", "loadClaudeAiConnectors", "slateAgent", "tidyMergedThreads", "tidyQuietDays"],
    workspaceKeys: ["custom_system_prompt", "allow_operator_questions", "thread_namer_prompt", "pr_text_prompt", "unattended_tool_policy"],
  },
  {
    id: "git",
    name: r.git,
    group: r.work,
    icon: GitBranch,
    section: GitSection,
    words: [
      p.writers,
      p.prWriter,
      "pull request model writer haiku sonnet fast",
      p.diffs,
      p.diffBase,
      p.mergeRequests,
      p.autoMergeRequest,
      p.worktrees,
      p.worktreeFolder,
      p.moveWorktrees,
      p.worktreesLayout,
      p.worktreesInSpace,
      p.workerFence,
      p.autoSyncRemotes,
      p.backgroundFetch,
      "worktree worktrees root checkout diff merge request pull request sync remotes fetch background fence scope",
    ],
    appKeys: ["pullRequestModel", "worktreesRoot", "worktreesLayout", "autoSyncRemotes", "backgroundFetch"],
    workspaceKeys: ["diff_base", "auto_merge_request", "worker_scope_enforcement"],
  },
  {
    id: "environments",
    name: r.environments,
    group: r.work,
    icon: Laptop,
    section: EnvironmentsSection,
    words: [
      l10n.environments.title,
      l10n.environments.shareHeading,
      l10n.environments.connectedHeading,
      l10n.environments.generateCode,
      l10n.environments.reposRootLabel,
      l10n.environments.showSpaceToggle,
      "environments lan remote laptop share pairing code tls fingerprint revoke mirror clone hide show space",
    ],
    appKeys: [],
    workspaceKeys: ["show_on_paired_computers"],
  },
  {
    id: "phone",
    name: r.phone,
    group: r.work,
    icon: Smartphone,
    section: PhoneSection,
    words: [l10n.environments.phone.heading, l10n.environments.phone.toggle, l10n.environments.phone.pairTitle, "phone mobile iphone android tailscale qr pair pairing code local network wifi"],
    appKeys: [],
    workspaceKeys: [],
  },
  {
    id: "localModels",
    name: r.localModels,
    group: r.work,
    icon: Cpu,
    section: LocalModelsSection,
    words: ["local models ollama hugging face huggingface download gguf offline slate llm"],
    appKeys: [],
    workspaceKeys: [],
  },
  {
    id: "providers",
    name: r.providers,
    group: r.work,
    icon: KeyRound,
    section: ProvidersSection,
    words: [
      l10n.settingsParts.integrations,
      p.harnessSignIn,
      p.cliAutoUpdate,
      p.mcpServers,
      p.wireMcp,
      p.manageMcp,
      l10n.acpAgents.title,
      l10n.acpAgents.add,
      "acp agent client protocol gemini goose opencode custom",
      "providers integrations harness sign in login claude codex grok antigravity agy gemini google muse meta cli update mcp servers",
      "accounts account add switch rename remove sign-in signed out",
    ],
    appKeys: ["agentCliAutoUpdate"],
    workspaceKeys: ["wire_workspace_mcp_servers"],
  },
  {
    id: "connections",
    name: r.connections,
    group: r.work,
    icon: Plug,
    section: ConnectionsSection,
    words: [
      l10n.settingsParts.gitHosts,
      l10n.settingsParts.outsideAgents,
      l10n.outside.endpoint,
      l10n.outside.agentsHeader,
      l10n.cliPath.rowTitle,
      "git hosts github gitlab gitea git gh glab gt install check now name email",
      "outside agents mcp endpoint url approved revoke token level slatectl command line terminal path install",
    ],
    appKeys: [],
    workspaceKeys: [],
  },
  {
    id: "plugins",
    name: r.plugins,
    group: r.work,
    icon: Puzzle,
    section: PluginsSection,
    words: [l10n.settingsParts.plugins, l10n.plugins.installed.heading, l10n.plugins.user.group, "plugins mods extensions panel deck widget page agent tools user a2ui install zip git"],
    appKeys: [],
    workspaceKeys: [],
  },
  {
    id: "privacy",
    name: r.privacy,
    group: r.help,
    icon: Lock,
    section: PrivacySection,
    words: [
      l10n.settingsParts.privacy,
      l10n.settingsParts.diagnostics,
      p.screenSharing,
      p.nameAccounts,
      p.eventLogTitle,
      l10n.diagnostics.recentFailures,
      "privacy content creator streaming recording email account names event log diagnostics errors failures problems copy reveal",
    ],
    appKeys: ["eventLogEnabled"],
    workspaceKeys: [],
  },
  {
    id: "about",
    name: r.about,
    group: r.help,
    icon: Info,
    section: AboutSection,
    words: [p.updates, p.autoUpdate, p.earlyBuilds, p.thirdPartyNotices, "about licences licenses notices voices updates early builds beta"],
    appKeys: ["autoUpdateOnStart", "earlyBuilds"],
    workspaceKeys: [],
  },
];

// Voice runs in the app's main process, so a browser tab has nothing to set there.
const CATEGORIES = ALL_CATEGORIES.filter((category) => CAPABILITIES.voice || category.id !== "voice");

/** The listed categories whose name, or one of whose settings, has every typed word; [live] adds words read now, by category id. */
function matching(asked: readonly string[], listed: Category[], live: Record<string, readonly string[]>): Category[] {
  if (asked.length === 0) return listed;
  return listed.filter((category) => matchesSearch(asked, [category.name, category.group, ...category.words, ...(live[category.id] ?? [])]));
}

/** The reopened dialog lands where it was left, for the app run. */
let lastCategory = CATEGORIES[0]!;

/** The Diagnostics entry's count of problems recorded since the page was last open. */
function useUnseenProblems(): number {
  return useSyncExternalStore(
    (listener) => diagnostics.subscribe(listener),
    () => diagnostics.unseenCount,
  );
}

export function Settings() {
  const asked = useStore((s) => s.settingsPage);
  const [picked, setPicked] = useState(lastCategory);
  const [part, setPart] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Bumped by Reset section, so the page reads its settings again.
  const [round, setRound] = useState(0);
  const page = useRef<HTMLDivElement>(null);
  const unseen = useUnseenProblems();
  // A page asked for opens, even with Settings already up; an aliased id lands on the part holding its settings.
  useEffect(() => {
    if (!asked) return;
    const target = settingsTarget(asked);
    const category = CATEGORIES.find((each) => each.id === target.page);
    if (!category) return;
    setQuery("");
    setPicked(category);
    setPart(target.part);
  }, [asked]);
  useEffect(() => {
    lastCategory = picked;
  }, [picked]);
  useEffect(() => {
    if (part) page.current?.querySelector(`[data-settings-part="${part}"]`)?.scrollIntoView({ block: "start" });
  }, [part, picked]);

  // A saved theme is found by its name.
  const { themes } = useLooks();
  // So is a plugin's page, whose row Sidebar lists.
  const installed = usePlugins((s) => s.installed);
  const pages = (installed ?? []).flatMap((each) => [each.manifest.name, ...(each.manifest.contributes?.pages ?? []).map((page) => page.title)]);
  const words = searchWords(query);
  const searching = words.length > 0;
  const found = matching(words, CATEGORIES, { general: themes.map((t) => t.name), sidebar: pages });
  // Every category found during this search stays mounted until it ends, so typing on does not repeat a section's reads.
  const [kept, setKept] = useState<readonly string[]>([]);
  const foundIds = found.map((category) => category.id).join(" ");
  useEffect(() => setKept((was) => (searching ? [...new Set([...was, ...foundIds.split(" ").filter(Boolean)])] : [])), [searching, foundIds]);
  const mounted = CATEGORIES.filter((category) => found.includes(category) || kept.includes(category.id));
  const close = () => showSettings(false);
  // A pressed button that goes away or is disabled leaves the focus on the body, outside the dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && e.target === document.body && showSettings(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const open = (category: Category) => {
    setPart(null);
    if (!searching) return setPicked(category);
    page.current?.querySelector(`[data-found="${category.id}"]`)?.scrollIntoView({ block: "start" });
  };
  const Section = picked.section;
  return (
    <div className={styles.scrim} onMouseDown={close}>
      <div className={styles.settings} role="dialog" aria-label={l10n.settings} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && close()}>
        <header className={styles.bar}>
          <h2 className={styles.title}>{l10n.settings}</h2>
          <IconButton title={l10n.close} onClick={close}>
            <X size={16} />
          </IconButton>
        </header>
        <div className={styles.body}>
          <nav className={styles.rail}>
            <label className={styles.search}>
              <Search size={13} />
              <input value={query} placeholder={l10n.settingsSearch} spellCheck={false} data-field="settings-search" autoFocus onChange={(e) => setQuery(e.target.value)} />
            </label>
            {found.map((category, index) => (
              <div key={category.id}>
                {category.group !== found[index - 1]?.group && <div className={styles.group}>{category.group}</div>}
                <button className={styles.category} aria-current={!searching && category === picked} data-category={category.id} onClick={() => open(category)}>
                  <category.icon size={15} />
                  <span className={styles.label}>{category.name}</span>
                  {/* A search hides the badge: the rail then shows only what matched. */}
                  {category.id === "privacy" && unseen > 0 && category !== picked && !searching && (
                    <span title={l10n.diagnostics.badgeTooltip(unseen)}>
                      <Count value={unseen} max={99} />
                    </span>
                  )}
                </button>
              </div>
            ))}
          </nav>
          {searching ? (
            <>
              {found.length === 0 && (
                <div className={styles.none}>
                  <div className={styles.noneTitle}>{l10n.settingsSearchNoMatch(query.trim())}</div>
                  <div>{l10n.settingsSearchNoMatchHint}</div>
                </div>
              )}
              <div className={styles.page} ref={page} data-search-results hidden={found.length === 0}>
                {mounted.map((category) => (
                  <div key={category.id} className={styles.found} data-found={category.id} hidden={!found.includes(category)}>
                    <h3 className={styles.foundHeading}>{l10n.settingsSearchIn(category.name)}</h3>
                    <SettingsSearchContext.Provider value={{ asked: words, category: category.name }}>
                      <category.section />
                    </SettingsSearchContext.Provider>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className={styles.page} ref={page} key={`${picked.id}-${round}`}>
              <div className={styles.head}>
                <div className={styles.crumbs}>
                  <span className={styles.crumb}>{picked.group}</span>
                  <ChevronRight size={13} />
                  <h3 className={styles.heading}>{picked.name}</h3>
                </div>
                {picked.workspaceKeys.length > 0 && (
                  <span className={styles.scope} title={l10n.settingsWorkspaceScopeSomeTooltip} data-scope="workspace">
                    <LayoutDashboard size={12} />
                    {l10n.settingsWorkspaceScopeTag}
                  </span>
                )}
                <ResetSection category={picked} onReset={() => setRound((n) => n + 1)} />
              </div>
              <Section />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Puts every changed setting of [category] back to its default once
 * confirmed: the app's through `useSave`, the open space's for this space
 * only. The space's are read again on the click, so a change made on the
 * page since it opened counts.
 */
function ResetSection(props: { category: Category; onReset: () => void }) {
  const { category } = props;
  const stored = useStore((s) => s.settings);
  const workspaceDir = useStore((s) => s.workspaceDir);
  const served = useStore((s) => s.status?.capabilities?.includes("wset1") ?? false);
  const { saveAll } = useSave();
  const [changed, setChanged] = useState<{ app: string[]; space: WorkspaceKey[] } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const dir = served && category.workspaceKeys.length > 0 ? workspaceDir : null;
  const appChanged = changedAppKeys(stored, category.appKeys);
  // With no space settings to read, the button knows now whether there is anything to reset.
  const idle = !dir && appChanged.length === 0;
  const check = async () => {
    setNote(null);
    try {
      const space = dir ? changedWorkspaceKeys((await ask({ type: "workspaceSettings", workspaceDir: dir }, "workspaceSettings")).values, category.workspaceKeys) : [];
      if (appChanged.length + space.length === 0) setNote(l10n.settingsResetSectionNothing);
      else setChanged({ app: appChanged, space });
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const reset = async ({ app, space }: { app: string[]; space: WorkspaceKey[] }) => {
    if (app.length > 0) await saveAll(resetValues(app));
    if (dir && space.length > 0) await ask({ type: "setWorkspaceSettings", workspaceDir: dir, values: resetValues(space) }, "workspaceSettings");
    // The sidebar's Sharing mark reads the store's copy, and paired computers follow the space's value.
    if (dir && space.includes("show_on_paired_computers")) await loadSpaceSharing(dir).then(() => reshareSpace(dir));
    props.onReset();
  };
  return (
    <>
      {note && (note === l10n.settingsResetSectionNothing ? <span className={styles.resetNote}>{note}</span> : <Refusal>{note}</Refusal>)}
      <Button variant="quiet" disabled={idle} title={idle ? l10n.settingsResetSectionNothing : undefined} data-action="reset-section" onClick={() => void check()}>
        <RotateCcw size={14} />
        {l10n.settingsResetSection}
      </Button>
      {changed && (
        <Confirm
          title={l10n.settingsResetSectionTitle(category.name)}
          body={l10n.settingsResetSectionBody}
          action={l10n.settingsResetSection}
          danger
          onConfirm={() => reset(changed)}
          onClose={() => setChanged(null)}
        />
      )}
    </>
  );
}
