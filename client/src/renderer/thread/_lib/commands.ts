// Carries out the slash commands this window owns on the open thread's
// chat. Each says what it did in a card; anything else is sent as a turn.
import type { Provider } from "../../../engine/wire.ts";
import { shownLogin } from "../../accounts/accounts.ts";
import type { CardDraft, CardOption, CardRow } from "../../chat/_lib/cards.ts";
import { parseTurn } from "../../chat/_lib/attachments.ts";
import type { SendExtras } from "../../chat/_components/Composer.tsx";
import { catalog, expandPrompt, resolve, type ArgumentOption, type Invocation, type SlashCommand } from "../../chat/_lib/slash.ts";
import { l10n } from "../../l10n.ts";
import { effortName, providerName } from "../../providers/providers.ts";
import {
  addCard,
  notify,
  askOnTheSide,
  askSideChat,
  hasSideChats,
  type SideAnswer,
  canSignInTo,
  chatInfo,
  clearThreadChat,
  codexInfo,
  loadThreadSkills,
  getState,
  goalCommand,
  loadCodexPrompts,
  loadWholeChat,
  openChatFile,
  openAgentFile,
  openIn,
  pickTuning,
  renameCodexThread,
  renameThread,
  saveChatExport,
  sendToThread,
  setApprovalMode,
  showSurface,
  signInTerminal,
  signOutChat,
  updateCard,
} from "../../store.ts";

type SideExchange = { question: string; answer: string };

/**
 * `/btw`: one card per question, filled as the answer comes. A follow-up
 * typed into an answered card is a new question that carries the exchanges
 * before it, since no side question is kept in the conversation.
 */
async function sideQuestion(threadId: string, command: string, question: string, earlier: SideExchange[]): Promise<void> {
  const id = addCard(threadId, { command, title: l10n.slashBtwAsking, busy: true });
  let stop: () => void;
  const heard = (side: SideAnswer) => {
    const body = side.answer || undefined;
    if (side.state === "running") return updateCard(threadId, id, { body });
    if (side.state === "failed") return updateCard(threadId, id, { busy: false, tone: "error", title: l10n.slashBtwFailed, body, note: side.error, actions: [] });
    if (side.state === "stopped") return updateCard(threadId, id, { busy: false, title: l10n.slashBtwStopped, body, actions: [] });
    const exchanges = [...earlier, { question, answer: side.answer }];
    updateCard(threadId, id, {
      busy: false,
      tone: "success",
      title: l10n.slashBtwAnswered,
      body,
      actions: [],
      reply: { placeholder: l10n.slashBtwFollowUp, send: (text) => void sideQuestion(threadId, `/btw ${text}`, text, exchanges) },
    });
  };
  try {
    stop = await askOnTheSide(question, earlier, heard);
  } catch (e) {
    const none = (e as { code?: string }).code === "chatUnavailable";
    updateCard(threadId, id, { busy: false, tone: none ? "warning" : "error", title: none ? l10n.slashBtwNoSession : l10n.slashBtwFailed, note: none ? l10n.slashBtwNoSessionNote : (e as Error).message });
    return;
  }
  // An answer that beat this line has already taken the card.
  if (!getState().cards[threadId]?.find((card) => card.id === id)?.busy) return;
  updateCard(threadId, id, {
    actions: [
      {
        id: "stop-side-question",
        label: l10n.slashBtwStop,
        run: () => {
          updateCard(threadId, id, { title: l10n.slashBtwStopping, actions: [] });
          stop();
        },
      },
    ],
  });
}

/**
 * `/side`, and `/btw` on a thread that keeps side chats: the panel opens
 * beside the thread, and a question typed with the command starts a new
 * side chat there. The card only says where the answer is.
 */
async function sideChat(say: (draft: Omit<CardDraft, "command">) => unknown, question: string): Promise<void> {
  showSurface("side");
  if (question === "") return void say({ title: l10n.slashSideOpened, note: l10n.slashSideOpenedNote, tone: "success" });
  try {
    await askSideChat(question);
    say({ title: l10n.slashSideAsked, note: l10n.slashSideAskedNote, tone: "success" });
  } catch (e) {
    const none = (e as { code?: string }).code === "chatUnavailable";
    say({ title: none ? l10n.slashBtwNoSession : l10n.slashBtwFailed, note: none ? l10n.slashBtwNoSessionNote : (e as Error).message, tone: none ? "warning" : "error" });
  }
}

const typedAs = (typed: Invocation): string => (typed.args ? `/${typed.name} ${typed.args}` : `/${typed.name}`);

/** The open thread's chat provider, as the engine lists it. */
function providerOf(): Provider | undefined {
  const s = getState();
  const id = s.chat?.provider || s.threads.find((t) => t.id === s.threadId)?.provider;
  return s.providers.find((p) => p.id === id);
}

/** What the picker offers after `/model ` and `/effort `: the provider's models and levels. */
export function argumentOptions(command: SlashCommand, index: number): ArgumentOption[] {
  const provider = providerOf();
  if (!provider) return [];
  const efforts = (): ArgumentOption[] => provider.efforts.map((e) => ({ value: e, label: effortName(e), description: l10n.slashEffortAbout[e] ?? "", primary: true }));
  if (command.action === "effort" && index === 0) return efforts();
  if (command.action !== "model") return [];
  if (index === 0) return provider.models.map((m) => ({ value: m.id, label: m.name, description: m.description ?? "", primary: m.primary }));
  return index === 1 && provider.id === "codex" ? efforts() : [];
}

/**
 * What the composer sends on a thread: a command of the window's own is
 * carried out here, and everything else is the agent's turn.
 */
export async function sendFromComposer(text: string, files: string[], extras: SendExtras = {}): Promise<boolean> {
  const s = getState();
  const threadId = s.threadId;
  const provider = providerOf();
  const runs = s.status?.capabilities?.includes("run1") ?? false;
  // Research mode and diagram mode ride a message to the agent, never a command of the window's.
  const modes = s.status?.capabilities?.includes("mcp1") ?? false;
  const research = extras.research && modes;
  const diagram = extras.diagram && modes;
  // The threads an `@` referred it to ride a message too, on an engine that carries them.
  const threadRefs = extras.threadRefs?.length && s.status?.capabilities?.includes("tref1") ? extras.threadRefs : undefined;
  const mode = research || diagram || threadRefs ? { ...(research ? { research } : {}), ...(diagram ? { diagram } : {}), ...(threadRefs ? { threadRefs } : {}) } : undefined;
  if (!threadId || !provider || !runs) return sendToThread(text, files, mode, extras.other);
  const reported = s.chat?.slashCommands;
  const capabilities = s.status?.capabilities ?? [];
  const served = capabilities.includes("slash1");
  const codex = provider.id === "codex" && capabilities.includes("slash2");
  const commands = catalog(provider.id, reported, capabilities, s.codexPrompts);
  const found = resolve(text, provider.id, commands, (reported?.length ?? 0) > 0);
  // A message may go into the running reply; a command waits for its own turn, whatever the setting.
  if (found.type === "message" || found.type === "cli") return sendToThread(text, files, found.type === "message" ? mode : undefined, found.type === "message" && extras.other);
  const command = typedAs(found.typed);
  const say = (draft: Omit<CardDraft, "command">) => addCard(threadId, { ...draft, command });
  if (found.type === "unknown") {
    const id = say({
      title: l10n.slashUnknown,
      note: l10n.slashUnknownNote,
      tone: "warning",
      actions: [
        {
          id: "send-as-message",
          label: l10n.slashSendAsMessage,
          run: () => {
            updateCard(threadId, id, { actions: [] });
            void sendToThread(text, files);
          },
        },
      ],
    });
    return true;
  }
  const { args } = found.typed;
  switch (found.command.action) {
    case "goal":
      return goalCommand(args, files);
    case "help":
      say({
        title: l10n.slashProviderCommands(provider.name),
        rows: [...commands]
          .sort((a, b) => Number(a.kind !== "own") - Number(b.kind !== "own"))
          .map((c) => ({ value: `/${c.name}`, mono: true, detail: c.description, trailing: c.source })),
        collapseAfter: 12,
        note: provider.id === "claude" && !reported?.length ? l10n.slashNotListedYet : l10n.slashTypeToPick,
      });
      return true;
    case "compact":
      if (s.chat?.working) {
        say({ title: l10n.slashMidTurn, note: l10n.slashMidTurnNote, tone: "warning" });
        return true;
      }
      // The CLI compacts; its own record of it is the divider in the conversation.
      if (!codex) return sendToThread(command, []);
      if ((s.chat?.messages.length ?? 0) === 0) {
        say({ title: l10n.slashNothingToCompact, tone: "warning" });
        return true;
      }
      return sendToThread(command, [], { command: "compact" });
    case "model":
      await modelCommand(threadId, provider, command, args);
      return true;
    case "effort":
      await effortCommand(threadId, provider, command, args);
      return true;
    case "permissions":
      permissionsCard(threadId, command);
      return true;
    case "status": {
      if (codex) {
        await codexStatus(threadId, provider, command);
        return true;
      }
      const info = served ? await chatInfo().catch(() => null) : null;
      const servers = info?.mcpServers ?? [];
      const rows = statusRows(provider);
      if (info?.sessionId) rows.push({ label: l10n.slashSession, value: info.sessionId, mono: true });
      if (info?.folder) rows.push({ label: l10n.slashFolder, value: info.folder, mono: true });
      const account = info?.account;
      // A named account shows by its name; a personal organisation is named after the email, so it hides with it.
      const shown = account?.email ? await shownLogin(account.email) : undefined;
      const named = shown !== undefined && shown !== account?.email;
      if (shown) rows.push({ label: l10n.slashAccount, value: shown });
      if (account?.organization && !named) rows.push({ label: l10n.slashOrganization, value: account.organization });
      if (account?.plan) rows.push({ label: l10n.slashPlan, value: account.plan });
      if (info?.listed) rows.push({ label: l10n.slashMcpServers, value: l10n.slashMcpConnected(servers.filter((m) => m.status === "connected").length, servers.length) });
      say({ title: l10n.slashSession, rows, note: provider.id === "claude" ? l10n.slashStatusNote : undefined });
      return true;
    }
    case "clear": {
      const id = say({
        title: l10n.slashClearTitle,
        note: l10n.slashClearNote,
        tone: "warning",
        actions: [
          {
            id: "clear",
            label: l10n.slashClearAction,
            run: () =>
              void clearThreadChat().then(
                () => updateCard(threadId, id, { title: l10n.slashCleared, note: undefined, tone: "success", actions: [] }),
                (e: Error) => updateCard(threadId, id, { title: l10n.slashClearFailed, note: e.message, tone: "error", actions: [] }),
              ),
          },
        ],
      });
      return true;
    }
    case "todos": {
      const todos = (await chatInfo().catch(() => null))?.todos ?? [];
      const done = todos.filter((t) => t.status === "completed").length;
      say({
        title: todos.length > 0 ? l10n.slashPlanDone(done, todos.length) : l10n.slashPlan,
        rows: todos.map((t) => ({
          value: t.text,
          trailing: l10n.slashTodoStatus[t.status],
          status: t.status === "completed" ? "ok" : t.status === "inProgress" ? "warning" : "off",
        })),
        note: todos.length > 0 ? undefined : l10n.slashNoPlan,
      });
      return true;
    }
    case "login": {
      if (!canSignInTo(provider.id)) {
        say({ title: l10n.slashNoSignIn(provider.name), tone: "warning" });
        return true;
      }
      const id = say({
        title: l10n.slashSignInTo(provider.name),
        note: l10n.slashSignInNote,
        actions: [
          {
            id: "sign-in",
            label: l10n.slashSignIn,
            run: () => {
              updateCard(threadId, id, { actions: [] });
              void signInTerminal(provider);
            },
          },
        ],
      });
      return true;
    }
    case "logout": {
      const settled = (card: Partial<CardDraft>) => updateCard(threadId, id, { note: undefined, actions: [], ...card });
      const id = say({
        title: l10n.slashSignOutTitle(provider.name),
        note: l10n.slashSignOutBody(provider.name),
        tone: "warning",
        actions: [
          { id: "stay", label: l10n.slashKeepSignedIn, run: () => settled({ title: l10n.slashStillSignedIn, tone: "info" }) },
          {
            id: "sign-out",
            label: l10n.slashSignOut,
            run: () => {
              settled({ busy: true });
              void signOutChat().then(
                () => settled({ title: l10n.slashSignedOutOf(provider.name), tone: "success", busy: false }),
                (e: Error) => settled({ title: l10n.slashCouldNotSignOut, note: e.message, tone: "error", busy: false }),
              );
            },
          },
        ],
      });
      return true;
    }
    case "prompt": {
      // Reread, so an edit to the file since the list was shown is what goes.
      const prompt = (await loadCodexPrompts()).find((p) => `prompts:${p.name}`.toLowerCase() === found.command.name.toLowerCase());
      if (!prompt) {
        say({ title: l10n.slashPromptGone, note: l10n.slashPromptGoneNote, tone: "warning" });
        return true;
      }
      return sendToThread(command, files, { payload: expandPrompt(prompt.body, args) });
    }
    case "mcp":
    case "agents":
    case "memory": {
      if (codex && found.command.action === "mcp") {
        await codexMcp(threadId, command);
        return true;
      }
      let info;
      try {
        info = await chatInfo();
      } catch (e) {
        say({ title: l10n.slashInfoFailed, note: (e as Error).message, tone: "error" });
        return true;
      }
      if (found.command.action === "mcp") {
        const servers = info?.mcpServers ?? [];
        say({
          title: l10n.slashMcpServers,
          rows: servers.map((m) => ({ value: m.name, mono: true, trailing: l10n.slashMcpStatus[m.status] ?? m.status })),
          note: servers.length > 0 ? undefined : info?.listed ? l10n.slashNoMcp : l10n.slashMcpNotListed,
        });
      } else if (found.command.action === "agents") {
        const agents = info?.agents ?? [];
        say({
          title: l10n.slashSubagents,
          rows: agents.map((name) => ({ value: name, mono: true })),
          note: agents.length > 0 ? undefined : provider.id === "claude" ? l10n.slashAgentsNotListed : l10n.slashNoSubagents(provider.name),
        });
      } else {
        const files = info?.memoryFiles ?? [];
        say({
          title: l10n.slashMemoryFiles,
          rows: files.map((f) => ({
            label: l10n.slashMemoryKinds[f.kind],
            value: f.path,
            mono: true,
            // A file outside the thread's repos is the system's to open.
            open: () =>
              void openChatFile(f.path).then((shown) => {
                if (!shown) void openAgentFile(f.path);
              }),
          })),
          note: files.length > 0 ? l10n.slashMemoryOpen : l10n.slashNoMemory,
        });
      }
      return true;
    }
    case "review":
      return sendToThread(command, [], { command: "review", focus: args });
    case "init":
      return sendToThread(command, [], { command: "init" });
    case "skills": {
      if (capabilities.includes("skills1")) {
        await threadSkillsCard(threadId, command, provider.name);
        return true;
      }
      if (codex) {
        await codexSkills(threadId, command);
        return true;
      }
      const skills = commands.filter((c) => c.kind !== "own");
      say({
        title: l10n.slashSkillsTitle,
        rows: skills.map((c) => ({ value: `/${c.name}`, mono: true, trailing: c.source })),
        collapseAfter: 12,
        note: skills.length > 0 ? undefined : reported?.length ? l10n.slashNoSkills : l10n.slashSkillsNotListed,
      });
      return true;
    }
    case "side":
      await sideChat(say, args);
      return true;
    case "btw":
      // Kept in the panel where the engine keeps side chats; else the one card it always was.
      if (hasSideChats(s)) await sideChat(say, args);
      else if (args === "") say({ title: l10n.slashBtwNeedsQuestion, note: l10n.slashBtwNeedsQuestionNote, tone: "warning" });
      else if ((s.chat?.messages.length ?? 0) === 0) say({ title: l10n.slashBtwNoSession, note: l10n.slashBtwNoSessionNote, tone: "warning" });
      else void sideQuestion(threadId, command, args, []);
      return true;
    case "export":
      await exportConversation(say);
      return true;
    case "diff":
      showSurface("turns");
      say({ title: l10n.slashOpenedDiff, note: l10n.slashOpenedDiffNote, tone: "success" });
      return true;
    case "rename":
      if (args === "") {
        say({ title: l10n.slashGiveName, note: l10n.slashGiveNameNote, tone: "warning" });
        return true;
      }
      try {
        await renameThread(threadId, args);
        // Codex keeps a name for its own conversation too; one that has not started has none to set.
        const unnamed = codex && (s.chat?.messages.length ?? 0) > 0 ? await renameCodexThread(args).then(() => null, (e: Error) => e.message) : null;
        say({ title: l10n.slashRenamed(args), note: unnamed === null ? undefined : l10n.slashCodexRenameFailed(unnamed), tone: "success" });
      } catch (e) {
        say({ title: l10n.slashRenameFailed, note: (e as Error).message, tone: "error" });
      }
      return true;
    case "resume":
      say({ title: l10n.slashResumes, note: l10n.slashResumesNote(provider.name) });
      return true;
    case "exit":
      say({ title: l10n.slashStaysOpen, note: l10n.slashStaysOpenNote });
      return true;
    default:
      say({ title: l10n.slashTerminalOnly, note: l10n.slashTerminalOnlyNote(provider.name, provider.id), tone: "warning" });
      return true;
  }
}

/** A note for a pick made while a reply is coming. */
const appliesNext = (): string | undefined => (getState().chat?.working ? l10n.slashAppliesNext : undefined);

/** `/model`: the provider's models to pick from, or `/model <name>` (and, on Codex, an effort after it). */
async function modelCommand(threadId: string, provider: Provider, command: string, args: string): Promise<void> {
  const [model, effort] = args.split(/\s+/).filter(Boolean);
  if (model) {
    const reset = model.toLowerCase() === "default";
    const level = provider.id === "codex" ? effort : undefined;
    await pickTuning({ model: reset ? provider.defaultModel : model, effort: level });
    const title = reset ? l10n.slashModelDefault : level ? l10n.slashModelSetWithEffort(model, level) : l10n.slashModelSet(model);
    addCard(threadId, { command, title, note: appliesNext(), tone: "success" });
    return;
  }
  const options = (): CardOption[] => {
    const chosen = getState().tuning?.model ?? provider.defaultModel;
    return provider.models.map((m) => ({ id: m.id, label: m.name, detail: m.description, selected: m.id === chosen }));
  };
  const first = provider.models[0]?.id;
  const id = addCard(threadId, {
    command,
    title: l10n.slashChooseModel,
    note: provider.id === "codex" && first ? l10n.slashOrTypeModelEffort(first) : l10n.slashOrTypeModel,
    options: options(),
    onPick: (picked) => void pickTuning({ model: picked }).then(() => updateCard(threadId, id, { options: options() })),
  });
}

/** `/effort`: the provider's levels to pick from, or `/effort <level>`. */
async function effortCommand(threadId: string, provider: Provider, command: string, args: string): Promise<void> {
  const level = args.toLowerCase();
  const tiers = provider.efforts;
  if (level !== "") {
    const reset = level === "auto" || level === "default";
    if (!reset && tiers.length > 0 && !tiers.includes(level)) {
      addCard(threadId, { command, title: l10n.slashEffortUnknown, note: l10n.slashEffortPickOne(tiers.map((t) => `\`${t}\``).join(", ")), tone: "warning" });
      return;
    }
    await pickTuning({ effort: reset ? provider.defaultEffort : level });
    addCard(threadId, { command, title: reset ? l10n.slashEffortDefault : l10n.slashEffortSet(level), note: appliesNext(), tone: "success" });
    return;
  }
  const options = (): CardOption[] => {
    const chosen = getState().tuning?.effort ?? provider.defaultEffort;
    return tiers.map((t) => ({ id: t, label: effortName(t), detail: l10n.slashEffortAbout[t], selected: t === chosen }));
  };
  const id = addCard(threadId, {
    command,
    title: l10n.slashChooseEffort,
    note: l10n.slashOrTypeEffort,
    options: options(),
    onPick: (picked) => void pickTuning({ effort: picked }).then(() => updateCard(threadId, id, { options: options() })),
  });
}

/** `/permissions`: ask each time, or full access. Turning the asking off is confirmed in the card. */
function permissionsCard(threadId: string, command: string): void {
  const options = (): CardOption[] => {
    const mode = getState().approvalMode;
    return [
      { id: "prompt", label: l10n.accessAsk, detail: l10n.accessAskAbout, selected: mode === "prompt" },
      { id: "auto", label: l10n.accessFull, detail: l10n.accessFullAbout, selected: mode === "auto" },
    ];
  };
  const settle = (mode: "prompt" | "auto") => void setApprovalMode(mode).then(() => updateCard(threadId, id, { options: options(), note: undefined, actions: [] }));
  const id = addCard(threadId, {
    command,
    title: l10n.slashToolApprovals,
    options: options(),
    onPick: (picked) => {
      if (picked === getState().approvalMode) return;
      if (picked === "prompt") return settle("prompt");
      updateCard(threadId, id, { note: l10n.accessFullConfirmTitle, actions: [{ id: "full-access", label: l10n.accessFull, run: () => settle("auto") }] });
    },
  });
}

function statusRows(provider: Provider): CardRow[] {
  const { tuning, approvalMode, providers } = getState();
  const model = tuning?.model ?? provider.defaultModel;
  const effort = tuning?.effort ?? provider.defaultEffort;
  return [
    { label: l10n.slashAgent, value: providerName(providers, provider.id) },
    { label: l10n.slashModel, value: model ?? l10n.slashDefault, mono: model !== undefined },
    { label: l10n.slashEffort, value: effort ? effortName(effort) : l10n.slashDefault },
    { label: l10n.slashPermissions, value: approvalMode === "auto" ? l10n.accessFull : l10n.accessAsk },
  ];
}

/** A time a limit resets at, as the operator's clock reads it: the day too when it is not today. */
function resetsAt(seconds: number): string {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const today = at.toDateString() === new Date().toDateString();
  return today ? l10n.slashResetsAt(time) : l10n.slashResetsOn(at.toLocaleDateString(undefined, { day: "numeric", month: "short" }), time);
}

/** Codex `/status`: the session's settings at once, then the account and its limits when Codex has answered. */
async function codexStatus(threadId: string, provider: Provider, command: string): Promise<void> {
  const base = statusRows(provider);
  const id = addCard(threadId, { command, title: l10n.slashSession, rows: base, busy: true });
  try {
    const info = await codexInfo("status");
    const rows = [...base];
    if (info?.sessionId) rows.push({ label: l10n.slashSession, value: info.sessionId, mono: true });
    const account = info?.account;
    // A named account shows by its name, never its email.
    const login = account?.email ? await shownLogin(account.email) : account?.kind;
    rows.push(account ? { label: l10n.slashAccount, value: login ?? account.kind, detail: account.plan } : { label: l10n.slashAccount, value: l10n.slashNotSignedIn, status: "error" });
    (info?.limits ?? []).forEach((w, index) => {
      const minutes = w.windowMinutes;
      const fallback = index === 0 ? l10n.slashShortLimit : l10n.slashWeeklyLimit;
      const label = minutes === undefined ? fallback : minutes >= 1440 ? l10n.slashDayLimit(Math.round(minutes / 1440)) : l10n.slashHourLimit(Math.round(minutes / 60));
      const used = Math.round(w.usedPercent);
      rows.push({ label, value: l10n.slashUsed(used), detail: w.resetsAt === undefined ? undefined : resetsAt(w.resetsAt), status: used >= 90 ? "error" : used >= 70 ? "warning" : "ok" });
    });
    updateCard(threadId, id, { rows, busy: false });
  } catch (e) {
    updateCard(threadId, id, { busy: false, note: l10n.slashCouldNotReadAccount((e as Error).message) });
  }
}

/** Codex `/mcp`: each configured server, how it stands for this thread and how many tools it serves. */
async function codexMcp(threadId: string, command: string): Promise<void> {
  const id = addCard(threadId, { command, title: l10n.slashMcpServers, note: l10n.slashAskingCodexMcp, busy: true });
  try {
    const servers = (await codexInfo("mcp"))?.mcpServers ?? [];
    const rows = servers.map((server): CardRow => {
      const worded = l10n.slashCodexMcpStatus[server.status];
      const why = server.error.replace(/^MCP startup failed:\s*/, "");
      const signedOut = server.status === "authenticationRequired" || server.authStatus === "notLoggedIn";
      const detail =
        server.status === "failed" && why
          ? l10n.slashDidNotStartWhy(why)
          : signedOut
            ? l10n.slashCodexMcpStatus.authenticationRequired
            : (worded ?? (server.error ? l10n.slashCouldNotListTools : server.authStatus === "oAuth" ? l10n.slashSignedIn : server.authStatus === "bearerToken" ? l10n.slashSignedInWithToken : undefined));
      const status = server.status === "failed" ? "error" : signedOut || (worded === undefined && server.error) ? "warning" : worded !== undefined ? "off" : "ok";
      return { value: server.name, mono: true, status, detail, trailing: l10n.slashToolCount(server.tools) };
    });
    updateCard(threadId, id, { busy: false, rows, note: servers.length > 0 ? undefined : l10n.slashNoMcp });
  } catch (e) {
    updateCard(threadId, id, { busy: false, tone: "error", title: l10n.slashCouldNotListMcp, note: (e as Error).message });
  }
}

/** `/skills` on an engine with `skills1`: every skill on the thread, its repo or `user`, each opening its SKILL.md. */
async function threadSkillsCard(threadId: string, command: string, providerName: string): Promise<void> {
  const id = addCard(threadId, { command, title: l10n.slashSkills, note: l10n.slashReadingSkills, busy: true });
  const skills = await loadThreadSkills(threadId);
  const own = skills.filter((s) => s.native).length;
  updateCard(threadId, id, {
    busy: false,
    rows: skills.map((s) => ({
      value: `$${s.name}`,
      mono: true,
      detail: s.userInvocable ? s.description : l10n.slashSkillAgentOnly,
      trailing: s.origin,
      open: () =>
        void openChatFile(s.path).then((shown) => {
          if (!shown) void openAgentFile(s.path);
        }),
    })),
    collapseAfter: 12,
    note: skills.length === 0 ? l10n.slashThreadNoSkills : l10n.slashThreadSkillsNote(providerName, own, skills.length),
  });
}

/** Codex `/skills`: the skills it finds for the thread's folder. */
async function codexSkills(threadId: string, command: string): Promise<void> {
  const id = addCard(threadId, { command, title: l10n.slashSkills, note: l10n.slashAskingCodexSkills, busy: true });
  try {
    const skills = (await codexInfo("skills"))?.skills ?? [];
    updateCard(threadId, id, {
      busy: false,
      rows: skills.map((skill) => ({ value: skill.name, mono: true, detail: skill.enabled ? skill.description : l10n.slashTurnedOff, trailing: skill.scope })),
      collapseAfter: 12,
      note: skills[0] ? l10n.slashMentionSkill(`$${skills[0].name}`) : l10n.slashCodexNoSkills,
    });
  } catch (e) {
    updateCard(threadId, id, { busy: false, tone: "error", title: l10n.slashCouldNotListSkills, note: (e as Error).message });
  }
}

/** `/export`: what was said, as markdown, onto the clipboard and into a file under the workspace's exports. */
async function exportConversation(say: (draft: Omit<CardDraft, "command">) => number): Promise<void> {
  // The chat comes in pages as it is scrolled: an export takes every turn.
  await loadWholeChat();
  const { chat, providers } = getState();
  const agent = providerName(providers, chat?.provider);
  const parts: string[] = [];
  for (const message of chat?.messages ?? []) {
    if (message.kind === "user") parts.push(`## ${l10n.slashExportYou}\n\n${parseTurn(message.text).text}\n`);
    else if (message.kind === "assistant" && message.text.trim()) parts.push(`## ${agent}\n\n${message.text}\n`);
    else if (message.kind === "relay") parts.push(`> ${message.text.replace(/\n/g, "\n> ")}\n`);
  }
  const markdown = parts.join("\n").trim();
  if (markdown === "") return void say({ title: l10n.slashNothingToExport });
  // Either half may fail alone: a window that is not in front cannot copy, an older engine cannot save.
  const [copied, saved] = await Promise.allSettled([navigator.clipboard.writeText(markdown), saveChatExport(markdown)]);
  const path = saved.status === "fulfilled" ? saved.value : null;
  if (copied.status === "rejected" && !path) {
    say({ title: l10n.slashExportFailed, note: (copied.reason as Error).message, tone: "error" });
    return;
  }
  say({
    title: copied.status === "rejected" ? l10n.slashExportSaved : path ? l10n.slashExportedAndSaved : l10n.slashExported,
    tone: "success",
    rows: path ? [{ label: l10n.slashSavedTo, value: path, mono: true, open: () => void openIn(null, [path]) }] : undefined,
  });
}
