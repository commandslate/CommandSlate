// Each running plugin's logic, in a sandboxed frame (sdk.ts), and the host
// that answers it: every call is checked against the plugin's manifest here,
// and the main process checks its own share again. Events go the other way:
// the workspace, threads, settings, icon pack, a surface's actions and
// edits, palette commands, menu items, row and composer buttons, slash
// commands (answered within a few seconds) and agents' tool calls.
import { threadOwnerProblem, type PluginHook, type PluginHostCall, type PluginManifest, type PluginToolCall, type ThreadBadge } from "../../../shared/plugins.ts";
import { dataQuery, getState, newTeammate, notify, selectThread, startPluginThread, subscribeStore, threadBranches, triggerTeammate } from "../../store.ts";
import { currentIconPack, subscribeIconPack } from "../../ui/icons/iconPack.ts";
import { useIconPackValue } from "./iconSpec.tsx";
import { composerCall, dropGrants } from "./composers.ts";
import { cardSurface, dataOf, dropSurface, loadAsset, marksKey, pluginsState, putPlugins, putSurface, setAtPath, settingsOf, surfaceKey } from "./plugins.ts";
import { l10n } from "../../l10n.ts";
import { CUSTOM_THEME_PREFIX } from "../../lib/customThemes.ts";
import { lookState, pickBackdrop, pickTheme, removeTheme, saveTheme } from "../../lib/looks.ts";
import { SCENE_THEMES, THEMES } from "../../lib/theme.ts";
import { givePicked, pickedPath, pickedPixels } from "./picked.ts";
import { askHost, settleHost, type DialogResult, type DialogSize, type HostPrompt } from "./prompts.ts";
import { frameAttached, frameHeard } from "./watchdog.ts";
import { pluginThread, threadRowsKey } from "./threadView.ts";

type Frame = { window: Window; manifest: PluginManifest; ready: boolean; queue: { event: string; payload: unknown }[] };

const frames = new Map<string, Frame>();

const MAX_COMPONENTS = 1500;
const MAX_CARDS = 20;
const CARD_ID = /^[A-Za-z0-9-]{1,64}$/;

function post(frame: Frame, message: Record<string, unknown>): void {
  frame.window.postMessage({ cs: 1, ...message }, "*");
}

/** Sends [event] to one plugin, or to every running plugin; queued until its frame has loaded. */
export function emitTo(plugin: string | null, event: string, payload: unknown): void {
  for (const [id, frame] of frames) {
    if (plugin !== null && id !== plugin) continue;
    if (frame.ready) post(frame, { event, payload });
    else frame.queue.push({ event, payload });
  }
}

/** A plugin's refusal of a request, with the code it gave, if any. */
export class PluginRefused extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const requests = new Map<number, { plugin: string; resolve: (value: unknown) => void; reject: (e: Error) => void }>();
let requestSeq = 0;

/** How long a component waits for a plugin to answer before giving up. */
const REQUEST_MS = 60_000;

/** Asks plugin [plugin] (its `cs.handle(name, fn)`) for [name] with [args], from [page]; given up on after [ms]. */
export function requestPlugin(plugin: string, name: string, args: unknown, page?: string, ms = REQUEST_MS): Promise<unknown> {
  return askPlugin(plugin, "request", (rid) => ({ rid, name, args, page: page ?? null }), ms);
}

/**
 * Sends [plugin] an [event] it answers (its payload carries the `rid` the
 * answer names): a request, or a slash command. Refused when it is not
 * running, or has not answered after [ms].
 */
export function askPlugin(plugin: string, event: string, payload: (rid: number) => unknown, ms: number): Promise<unknown> {
  if (!frames.has(plugin)) return Promise.reject(new PluginRefused("This plugin isn't running."));
  const rid = ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      requests.delete(rid);
      reject(new PluginRefused("The plugin did not answer in time.", "timeout"));
    }, ms);
    requests.set(rid, {
      plugin,
      resolve: (v) => (window.clearTimeout(timer), resolve(v)),
      reject: (e) => (window.clearTimeout(timer), reject(e)),
    });
    emitTo(plugin, event, payload(rid));
  });
}

/** The surfaces of each plugin's dialogs, up or waiting their turn. */
const dialogs = new Map<string, Set<string>>();
/** A dialog's id as the frame names it, and the surface it is drawn on. */
const DIALOG_ID = /^d[0-9]{1,9}$/;
const dialogSurface = (id: string) => `~dialog-${id}`;
const SIZES: DialogSize[] = ["small", "medium", "large"];
const label = (v: unknown, max = 40): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Whether [prompt] is one of [plugin]'s dialogs or prompts, which go when it stops. */
const pluginsOwn = (plugin: string) => (prompt: HostPrompt) => (prompt.kind === "dialog" || prompt.kind === "prompt") && prompt.pluginId === plugin;

/** What a closed dialog or prompt of a stopped plugin answers: cancelled. */
const cancelled = (prompt: HostPrompt): unknown =>
  prompt.kind === "dialog" ? ({ action: "cancel", data: dataOf(surfaceKey(prompt.pluginId, prompt.surface)) } satisfies DialogResult) : null;

function fail(plugin: string, reason: string): void {
  putPlugins({ errors: { ...pluginsState().errors, [plugin]: reason } });
}

const currentWorkspace = () => {
  const s = getState();
  const ws = s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);
  return ws ? { dir: ws.workspaceDir, name: ws.label || ws.name, folders: ws.folders ?? [] } : null;
};

/** The open space's threads, or with [allSpaces] every space's as last read, each with the app's live reading of it; git and CI facts with [git]. */
function threadList(allSpaces: boolean, git: boolean) {
  const s = getState();
  const here = s.workspaceDir;
  const list = s.threads.map((t) => pluginThread(t, s.threadRows[t.id], here, git));
  if (!allSpaces) return list;
  for (const [dir, threads] of Object.entries(s.spaceThreads)) {
    if (dir === here) continue;
    for (const t of threads) list.push(pluginThread(t, s.threadRows[t.id], dir, git));
  }
  return list;
}

/** One call from [plugin]'s frame; resolves with what it gets back, or throws its reason. */
async function handle(plugin: string, manifest: PluginManifest, method: string, params: Record<string, unknown>): Promise<unknown> {
  const p = manifest.permissions ?? {};
  const need = (granted: unknown, what: string) => {
    if (!granted) throw new Error(`${manifest.name} has no ${what} permission in its plugin.json`);
  };
  const owned = (id: unknown): string => {
    const known =
      [...(manifest.contributes?.pages ?? []), ...(manifest.contributes?.deckWidgets ?? [])].some((x) => x.id === id) ||
      Object.keys(pluginsState().cards[plugin] ?? {}).some((card) => cardSurface(card) === id) ||
      (typeof id === "string" && (dialogs.get(plugin)?.has(id) ?? false));
    if (typeof id !== "string" || !known) throw new Error(`${String(id)} is not one of this plugin's pages, deck widgets, cards or open dialogs`);
    return id;
  };
  switch (method) {
    case "page.render": {
      const key = surfaceKey(plugin, owned(params.page));
      const list = params.components;
      if (!Array.isArray(list) || list.length > MAX_COMPONENTS) throw new Error(`render takes a list of at most ${MAX_COMPONENTS} components`);
      putSurface(key, (was) => {
        const components = { ...was.components };
        for (const c of list as Record<string, unknown>[]) if (c && typeof c.id === "string") components[c.id] = c;
        return { ...was, components, version: was.version + 1 };
      });
      // Images a render names are read from the plugin's folder once.
      for (const c of list as Record<string, unknown>[]) for (const k of ["image", "mark"]) if (typeof c?.[k] === "string" && !(c[k] as string).includes(":")) loadAsset(plugin, c[k] as string);
      return null;
    }
    case "page.count": {
      // Under one space's row with [space] (its dir); else the row of the space on screen.
      const page = surfaceKey(plugin, owned(params.page));
      const key = typeof params.space === "string" && params.space !== "" ? marksKey(page, params.space) : page;
      const { [key]: _was, ...counts } = pluginsState().counts;
      putPlugins({ counts: typeof params.count === "number" && Number.isFinite(params.count) ? { ...counts, [key]: Math.max(0, Math.floor(params.count)) } : counts });
      return null;
    }
    case "page.marks": {
      // Up to four of the plugin's own images, for the page's row under one space; none clears them.
      const key = marksKey(surfaceKey(plugin, owned(params.page)), String(params.space ?? ""));
      const { [key]: _was, ...marks } = pluginsState().marks;
      const list = (Array.isArray(params.marks) ? params.marks : [])
        .filter(
          (m): m is Record<string, unknown> => Boolean(m) && typeof m === "object" && typeof (m as { image?: unknown }).image === "string" && !String((m as { image: string }).image).includes(":"),
        )
        .slice(0, 4)
        .map((m) => ({
          image: String(m.image),
          ...(typeof m.name === "string" ? { name: m.name } : {}),
          ...(typeof m.color === "string" && /^#[0-9a-f]{3,8}$/i.test(m.color) ? { color: m.color } : {}),
        }));
      if (typeof params.space !== "string" || params.space === "") throw new Error("marks takes the space's dir");
      putPlugins({ marks: list.length > 0 ? { ...marks, [key]: list } : marks });
      for (const m of list) loadAsset(plugin, m.image);
      return null;
    }
    case "workspace.list":
      return getState().workspaces.map((w) => ({ dir: w.workspaceDir, name: w.label || w.name }));
    case "page.data": {
      const key = surfaceKey(plugin, owned(params.page));
      putSurface(key, (was) => ({ ...was, data: setAtPath(was.data, String(params.path ?? "/"), params.value), dataVersion: was.dataVersion + 1 }));
      return null;
    }
    case "host": {
      const answer = await window.commandslate.pluginHost(plugin, params as PluginHostCall);
      if (!answer.ok) throw new Error(answer.reason);
      return answer.value;
    }
    case "ui.notify": {
      const kind = ["success", "warning", "error"].includes(params.kind as string) ? (params.kind as "success") : "success";
      const labelOf = (v: unknown) => (v && typeof v === "object" && typeof (v as { label?: unknown }).label === "string" ? (v as { label: string }).label : null);
      const [action, also] = [labelOf(params.action), labelOf(params.also)];
      // Which button was pressed ("action" or "also"), or null once the notice has gone.
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => resolve(null), 30_000);
        const pressed = (which: string) => () => {
          window.clearTimeout(timer);
          resolve(which);
        };
        notify(
          kind,
          [String(params.text ?? "")],
          undefined,
          action ? { label: action, run: pressed("action") } : undefined,
          true,
          undefined,
          action && also ? { label: also, run: pressed("also") } : undefined,
        );
      });
    }
    case "ui.confirm":
      return askHost({ kind: "confirm", plugin: manifest.name, title: String(params.title ?? ""), body: String(params.body ?? ""), confirm: String(params.confirm ?? "") });
    case "ui.dialog": {
      // A form drawn with the page catalog in the app's own dialog, from anywhere: no page of the plugin need be open.
      if (typeof params.id !== "string" || !DIALOG_ID.test(params.id)) throw new Error("a dialog's id is the frame's own");
      if (!Array.isArray(params.components) || params.components.length === 0) throw new Error("a dialog takes its components, with one whose id is root");
      const surface = dialogSurface(params.id);
      const mine = dialogs.get(plugin) ?? new Set<string>();
      if (mine.has(surface)) throw new Error("that dialog is already open");
      if (mine.size >= 8) throw new Error("a plugin has at most 8 dialogs up or waiting");
      mine.add(surface);
      dialogs.set(plugin, mine);
      const key = surfaceKey(plugin, surface);
      try {
        await handle(plugin, manifest, "page.render", { page: surface, components: params.components });
        if (params.data !== undefined) await handle(plugin, manifest, "page.data", { page: surface, path: "/", value: params.data });
      } catch (e) {
        mine.delete(surface);
        dropSurface(key);
        throw e;
      }
      const actions = (Array.isArray(params.actions) ? params.actions : [])
        .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === "object")
        .map((a) => ({ name: label(a.name, 64) ?? "", label: label(a.label) ?? "" }))
        .filter((a) => a.name && a.label && a.name !== "cancel" && a.name !== "submit")
        .slice(0, 2);
      try {
        return await askHost({
          kind: "dialog",
          plugin: manifest.name,
          pluginId: plugin,
          surface,
          title: label(params.title, 120) ?? manifest.name,
          submitLabel: label(params.submitLabel),
          cancelLabel: label(params.cancelLabel),
          size: SIZES.includes(params.size as DialogSize) ? (params.size as DialogSize) : "small",
          actions,
          validate: label(params.validate, 128),
        });
      } finally {
        mine.delete(surface);
        dropSurface(key);
      }
    }
    case "ui.dialogClose": {
      // The plugin closes its own dialog, with the action it gives and the data as the operator left it.
      if (typeof params.id !== "string" || !DIALOG_ID.test(params.id)) return null;
      const surface = dialogSurface(params.id);
      const action = label(params.action, 64) ?? "cancel";
      settleHost(
        (p) => p.kind === "dialog" && p.pluginId === plugin && p.surface === surface,
        () => ({ action, data: dataOf(surfaceKey(plugin, surface)) }) satisfies DialogResult,
      );
      return null;
    }
    case "ui.prompt":
      return askHost({
        kind: "prompt",
        plugin: manifest.name,
        pluginId: plugin,
        title: label(params.title, 120) ?? manifest.name,
        label: label(params.label, 120) ?? "",
        placeholder: label(params.placeholder, 200),
        value: typeof params.value === "string" ? params.value.slice(0, 10_000) : "",
        multiline: params.multiline === true,
      });
    case "composer.edit":
      return composerCall(plugin, params.op, params.text, params.composer);
    case "workspace.current":
      return currentWorkspace();
    case "threads.list":
      need(p.threads, "threads");
      return threadList(params.allSpaces === true, Boolean(p.git));
    case "threads.open":
      need(p.threads, "threads");
      if (typeof params.id === "string" && getState().threads.some((t) => t.id === params.id)) selectThread(params.id);
      return null;
    case "threads.start": {
      need(p.threads === "write", "threads: write");
      const brief = String(params.brief ?? "");
      const repos = Array.isArray(params.repos) ? (params.repos as string[]) : [];
      const coordinator = params.coordinator === true;
      // A teammate's own thread starts at once, nested under it as its start_thread's are.
      if (params.teammateId !== undefined) {
        const problem = threadOwnerProblem(params.teammateId, getState().team);
        if (problem) throw new Error(problem);
        if (!getState().status?.capabilities?.includes("tmown1")) throw new Error("this CommandSlate's engine cannot start a teammate's own thread");
        return startPluginThread({ title: String(params.title ?? ""), brief, repos, teammateId: params.teammateId as string, coordinator });
      }
      if (params.dialog === false) return startPluginThread({ title: String(params.title ?? ""), brief, repos, coordinator });
      return askHost({
        kind: "startThread",
        plugin: manifest.name,
        pluginId: plugin,
        briefRequest:
          params.briefRequest && typeof params.briefRequest === "object" && typeof (params.briefRequest as { name?: unknown }).name === "string"
            ? { name: (params.briefRequest as { name: string }).name, args: (params.briefRequest as { args?: unknown }).args ?? null }
            : undefined,
        briefPlaceholder: typeof params.briefPlaceholder === "string" ? params.briefPlaceholder : undefined,
        heading: String(params.heading ?? params.title ?? ""),
        title: String(params.title ?? ""),
        subtitle: typeof params.subtitle === "string" ? params.subtitle : undefined,
        brief,
        rememberKey: typeof params.rememberKey === "string" ? `${plugin}:${params.rememberKey}` : undefined,
        repos: Array.isArray(params.repos) ? params.repos.filter((r): r is string => typeof r === "string").slice(0, 32) : undefined,
      });
    }
    case "team.list":
      need(manifest.contributes?.hooks?.includes("bot.trigger"), "bot.trigger hook");
      return getState().team.map((m) => ({ id: m.id, name: m.name, role: m.role ?? null }));
    case "team.add": {
      need(manifest.contributes?.hooks?.includes("bot.trigger"), "bot.trigger hook");
      const role = params.role;
      if (role !== undefined && typeof role !== "string") throw new Error("add takes { role? }");
      const s = getState();
      if (!s.workspaceDir) throw new Error("no workspace is open");
      if (!s.status?.capabilities?.includes("teamw1")) throw new Error("this space's team cannot be changed here");
      // The operator fills in and saves the form; nothing is made until they do.
      newTeammate(role || undefined);
      return null;
    }
    case "team.trigger": {
      need(manifest.contributes?.hooks?.includes("bot.trigger"), "bot.trigger hook");
      const [teammateId, text] = [params.teammateId, params.text];
      if (typeof teammateId !== "string" || typeof text !== "string" || !text.trim()) throw new Error("trigger takes { teammateId, text, event? }");
      // The source is always the asking plugin, so who-can-ask holds.
      return { status: await triggerTeammate(plugin, teammateId, typeof params.event === "string" ? params.event : "", text) };
    }
    case "threads.branches":
      need(p.git, "git");
      if (typeof params.id !== "string") throw new Error("branches takes a thread id");
      return threadBranches(params.id);
    case "data.query":
      need(p.data === "read", 'data: "read"');
      if (typeof params.sql !== "string") throw new Error("query takes SQL text");
      return dataQuery(params.sql, Array.isArray(params.params) ? params.params : []);
    case "repos.list": {
      need(p.threads, "threads");
      const s = getState();
      const ws = s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);
      return ws ? window.commandslate.workspaceRepos(ws.root ?? null, ws.folders ?? []) : [];
    }
    case "badges.set": {
      need(manifest.contributes?.threadBadges, "contributes.threadBadges");
      if (typeof params.threadId !== "string") throw new Error("badges.set takes a thread id");
      const mine = { ...(pluginsState().badges[plugin] ?? {}) };
      const badge = params.badge as ThreadBadge | null;
      if (badge && typeof badge.label === "string") {
        mine[params.threadId] = badge;
        if (badge.image) loadAsset(plugin, badge.image);
      } else delete mine[params.threadId];
      putPlugins({ badges: { ...pluginsState().badges, [plugin]: mine } });
      // The engine's thread list carries it to the phone.
      const kept = mine[params.threadId] ?? null;
      const published = await window.commandslate.pluginHost(plugin, { op: "publish", key: `threadBadge:${params.threadId}`, value: kept });
      if (!published.ok) throw new Error(published.reason);
      return null;
    }
    case "cards.show": {
      need(manifest.contributes?.cards, "contributes.cards");
      const id = params.id;
      const target = params.target as { kind?: unknown; id?: unknown } | undefined;
      if (typeof id !== "string" || !CARD_ID.test(id)) throw new Error("a card's id is letters, digits and hyphens");
      if (!target || (target.kind !== "teammate" && target.kind !== "thread") || typeof target.id !== "string" || !target.id)
        throw new Error('a card goes above a { kind: "teammate" | "thread", id } composer');
      const mine = pluginsState().cards[plugin] ?? {};
      if (!(id in mine) && Object.keys(mine).length >= MAX_CARDS) throw new Error(`a plugin shows at most ${MAX_CARDS} cards`);
      putPlugins({ cards: { ...pluginsState().cards, [plugin]: { ...mine, [id]: `${target.kind}:${target.id}` } } });
      // A card's components are its page's: drawn with the same catalog, held to the same checks.
      return handle(plugin, manifest, "page.render", { page: cardSurface(id), components: params.components });
    }
    case "cards.clear": {
      const id = String(params.id ?? "");
      const { [id]: _gone, ...mine } = pluginsState().cards[plugin] ?? {};
      const { [surfaceKey(plugin, cardSurface(id))]: _surface, ...surfaces } = pluginsState().surfaces;
      putPlugins({ cards: { ...pluginsState().cards, [plugin]: mine }, surfaces });
      return null;
    }
    case "request.answer": {
      const rid = typeof params.rid === "number" ? params.rid : -1;
      const waiting = requests.get(rid);
      if (!waiting || waiting.plugin !== manifest.id) return null;
      requests.delete(rid);
      if (params.ok === true) waiting.resolve(params.value);
      else waiting.reject(new PluginRefused(String(params.reason ?? "The plugin refused."), typeof params.code === "string" ? params.code : undefined));
      return null;
    }
    case "tools.answer": {
      const result = params.result as { text?: unknown; isError?: unknown } | undefined;
      if (typeof params.requestId !== "string") return null;
      await window.commandslate.answerPluginTool(params.requestId, { text: String(result?.text ?? ""), isError: result?.isError === true });
      return null;
    }
    case "themes.list": {
      need(p.themes, "themes");
      const { themes } = lookState();
      return {
        current: getState().settings.themeId ?? null,
        builtIn: [...THEMES, ...SCENE_THEMES].map((t) => t.key),
        saved: themes.map((t) => ({ id: t.key.slice(CUSTOM_THEME_PREFIX.length), key: t.key, name: t.name, dark: t.dark })),
      };
    }
    case "themes.save": {
      need(p.themes, "themes");
      const theme = params.theme;
      if (!theme || typeof theme !== "object" || Array.isArray(theme)) throw new Error("themes.save takes { theme, wallpaper?, apply? }");
      const wallpaperPath = params.wallpaper == null ? undefined : pickedPath(plugin, params.wallpaper);
      return { key: await saveTheme(theme as Record<string, unknown>, { wallpaperPath, apply: params.apply === true }) };
    }
    case "themes.apply": {
      need(p.themes, "themes");
      const key = params.key;
      if (key !== null && (typeof key !== "string" || ![...THEMES, ...SCENE_THEMES, ...lookState().themes].some((t) => t.key === key)))
        throw new Error(`no theme "${String(key)}": a key from themes.list, or null for Default`);
      await pickTheme(key);
      return null;
    }
    case "themes.remove": {
      need(p.themes, "themes");
      if (typeof params.id !== "string") throw new Error("themes.remove takes a saved theme's id");
      await removeTheme(params.id);
      return null;
    }
    case "backdrops.apply": {
      need(p.themes, "themes");
      const id = params.id;
      if (id !== null && id !== "off" && !(typeof id === "string" && lookState().backdrops.some((b) => b.id === id)))
        throw new Error('backdrops.apply takes a saved backdrop id, "off", or null to follow the theme');
      await pickBackdrop(id as string | null);
      return null;
    }
    case "files.pick": {
      need(p.files, "files");
      const paths = await window.commandslate.pickFiles({ message: String(params.message ?? l10n.plugins.installed.pickMessage), prompt: String(params.prompt ?? l10n.plugins.installed.pickPrompt) });
      return paths.slice(0, params.multiple === true ? 32 : 1).map((path) => givePicked(plugin, path));
    }
    case "files.image":
      need(p.files, "files");
      return pickedPixels(plugin, params.handle, params.size);
    case "settings.get": {
      const plugin = pluginsState().installed?.find((x) => x.manifest.id === manifest.id);
      return plugin ? settingsOf(plugin) : {};
    }
    case "icons.pack":
      return useIconPackValue();
    case "log": {
      const text = String(params.text ?? "");
      console.info(`[plugin ${plugin}] ${text}`);
      if (/^(error|unhandled):/.test(text)) fail(plugin, text);
      return null;
    }
    default:
      throw new Error(`unknown call ${method}`);
  }
}

window.addEventListener("message", (e) => {
  const m = e.data as { cs?: number; id?: number; method?: string; params?: Record<string, unknown>; pong?: unknown } | null;
  if (!m || m.cs !== 1) return;
  const entry = [...frames.entries()].find(([, f]) => f.window === e.source);
  if (!entry) return;
  const [plugin, frame] = entry;
  frameHeard(plugin);
  if (typeof m.method !== "string" || typeof m.id !== "number") return;
  const id = m.id;
  handle(plugin, frame.manifest, m.method, m.params ?? {}).then(
    (value) => post(frame, { id, ok: true, value: value ?? null }),
    (err: unknown) => post(frame, { id, ok: false, reason: err instanceof Error ? err.message : String(err) }),
  );
});

/**
 * Called by the frame's element as soon as it has a window, before its
 * document loads: the calls its scripts make while they first run are
 * answered, and events wait for it to load.
 */
export function registerFrame(plugin: string, manifest: PluginManifest, window: Window): void {
  const was = frames.get(plugin);
  if (was?.window === window) return;
  frames.set(plugin, { window, manifest, ready: false, queue: was && !was.ready ? was.queue : [] });
}

/** Called by the frame's element once its document has loaded: the queue goes, with what it starts from. */
export function attachFrame(plugin: string, manifest: PluginManifest, window: Window): void {
  const frame: Frame = { window, manifest, ready: true, queue: [] };
  const was = frames.get(plugin);
  frames.set(plugin, frame);
  for (const q of was?.queue ?? []) post(frame, { event: q.event, payload: q.payload });
  post(frame, { event: "workspace", payload: currentWorkspace() });
  post(frame, { event: "ready", payload: { iconPack: useIconPackValue() } });
  frameAttached(plugin);
}

/** Pings [plugin]'s loaded frame for the watchdog (watchdog.ts); false when it has none to ping. */
export function pingFrame(plugin: string): boolean {
  const frame = frames.get(plugin);
  if (!frame?.ready) return false;
  post(frame, { event: "ping", payload: Date.now() });
  return true;
}

/** [plugin]'s frame [window] is gone (null: it never had one); a newer frame already in its place (a restart) stays. */
export function detachFrame(plugin: string, window: Window | null): void {
  if (window === null) return;
  if (frames.get(plugin)?.window === window) frames.delete(plugin);
  for (const [rid, waiting] of requests) {
    if (waiting.plugin !== plugin) continue;
    requests.delete(rid);
    waiting.reject(new PluginRefused("This plugin isn't running."));
  }
  // Its dialogs and prompts close, cancelled, and it may no longer write in a composer.
  settleHost(pluginsOwn(plugin), cancelled);
  dropGrants(plugin);
  // A stopped plugin's surfaces stay drawn as last rendered; its badges and cards go.
  const { [plugin]: _gone, ...badges } = pluginsState().badges;
  const { [plugin]: _cards, ...cards } = pluginsState().cards;
  putPlugins({ badges, cards });
}

export function sendToolCall(call: PluginToolCall): void {
  if (!frames.has(call.plugin)) {
    void window.commandslate.answerPluginTool(call.requestId, { text: `The ${call.plugin} plugin is not running.`, isError: true });
    return;
  }
  if (call.hook !== undefined && !(frames.get(call.plugin)?.manifest.contributes?.hooks ?? []).includes(call.hook as PluginHook)) {
    void window.commandslate.answerPluginTool(call.requestId, { text: `The ${call.plugin} plugin does not answer ${call.hook}.`, isError: true });
    return;
  }
  emitTo(call.plugin, "toolCall", call);
}

subscribeIconPack(() => emitTo(null, "iconPack", currentIconPack()));

// The workspace and its threads, as they move.
let lastWorkspace: string | null | undefined;
let lastThreads: unknown;
let lastSpaceThreads: unknown;
let lastRows: unknown;
let lastRowsKey = "";
let lastView: string | undefined;
let lastTeam: unknown;
subscribeStore(() => {
  const s = getState();
  // The workspace's teammates changed: told only to the plugins that may read them (cs.team.list).
  if (s.team !== lastTeam) {
    const first = lastTeam === undefined;
    lastTeam = s.team;
    if (!first) for (const [id, frame] of frames) if (frame.manifest.contributes?.hooks?.includes("bot.trigger")) emitTo(id, "team", null);
  }
  // A plugin is told when one of its pages comes on screen, and when it goes.
  if (s.view !== lastView) {
    const was = lastView?.startsWith("plugin:") ? lastView.slice(7).split("/") : null;
    const now = s.view.startsWith("plugin:") ? s.view.slice(7).split("/") : null;
    lastView = s.view;
    if (was) emitTo(was[0]!, "pageHidden", { page: was[1] });
    if (now) emitTo(now[0]!, "pageShown", { page: now[1] });
  }
  if (s.workspaceDir !== lastWorkspace) {
    lastWorkspace = s.workspaceDir;
    emitTo(null, "workspace", currentWorkspace());
  }
  // The live reading (working, waiting on the operator, git, CI) changes without the records doing so.
  let rowsChanged = false;
  if (s.threadRows !== lastRows) {
    lastRows = s.threadRows;
    const key = threadRowsKey(s.threadRows);
    rowsChanged = key !== lastRowsKey;
    lastRowsKey = key;
  }
  if (s.threads !== lastThreads || s.spaceThreads !== lastSpaceThreads || rowsChanged) {
    lastThreads = s.threads;
    lastSpaceThreads = s.spaceThreads;
    emitTo(null, "threads", null);
  }
});
