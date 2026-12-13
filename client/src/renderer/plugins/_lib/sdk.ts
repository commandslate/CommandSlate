// The page a plugin's logic runs in: a sandboxed frame with no origin, no
// network (its CSP allows nothing but its own inline script) and no reach
// into the window, holding the `cs` object below and then the plugin's script.
// Everything `cs` does is a message to the window's host (runtime.ts),
// which checks it against the plugin's manifest. docs/plugins/runtime.md is this
// API's reference.

/** The frame's `cs` object, as source. Kept as plain ES2022 so no build step touches it. */
const SDK = String.raw`
(() => {
  "use strict";
  const parentWindow = window.parent;
  let seq = 0;
  const waiting = new Map();
  const listeners = new Map();
  const tools = new Map();
  // A call that waits on the operator (a dialog, a sign-in, a picked file) waits as long as they take;
  // every other call is given up on after a while, so a lost answer never leaves the plugin waiting for good.
  const OPEN_ENDED = new Set(["threads.start", "ui.confirm", "ui.notify", "ui.dialog", "ui.prompt", "files.pick", "composer.edit"]);
  const OPEN_ENDED_HOST = new Set(["oauth"]);
  const CALL_MS = 30000;
  const FETCH_MS = 90000;
  const limitOf = (method, params) =>
    OPEN_ENDED.has(method) || (method === "host" && OPEN_ENDED_HOST.has(params && params.op)) ? 0 : method === "host" && params && params.op === "fetch" ? FETCH_MS : CALL_MS;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const ms = limitOf(method, params);
      const timer = ms
        ? setTimeout(() => {
            if (!waiting.delete(id)) return;
            const e = new Error(method + (method === "host" ? " " + params.op : "") + " timed out");
            e.code = "timeout";
            reject(e);
          }, ms)
        : null;
      waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      parentWindow.postMessage({ cs: 1, id, method, params }, "*");
    });
  const emit = (event, payload) => {
    for (const fn of listeners.get(event) ?? []) {
      try {
        const out = fn(payload);
        if (out && typeof out.catch === "function") out.catch((e) => console.error(e));
      } catch (e) {
        console.error(e);
      }
    }
  };
  window.addEventListener("message", (e) => {
    if (e.source !== parentWindow || !e.data || e.data.cs !== 1) return;
    const m = e.data;
    if (m.id !== undefined) {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.ok) w.resolve(m.value);
      else w.reject(new Error(m.reason));
      return;
    }
    // The host's watchdog: answered at once, while this frame's loop still turns.
    if (m.event === "ping") return void parentWindow.postMessage({ cs: 1, pong: m.payload }, "*");
    if (m.event === "toolCall") return void runTool(m.payload);
    if (m.event === "request") return void answerRequest(m.payload);
    if (m.event === "slash") return void answerSlash(m.payload);
    emit(m.event, m.payload);
  });
  const handlers = new Map();
  // A slash command: the first listener to answer says what the composer does; the host waits only a few seconds.
  // { dialog, answer } opens a dialog and, once it closes, does with the composer what answer(result) answers.
  // (Not "then": an object with a then is a thenable, and awaiting it would never end.)
  const plain = (a) => (a && typeof a === "object" ? { insert: a.insert, replace: a.replace, send: a.send } : null);
  const onComposer = (a, composer) => {
    if (!a || typeof a !== "object") return;
    for (const op of ["replace", "insert", "send"]) if (typeof a[op] === "string") return void call("composer.edit", { op, text: a[op], composer });
  };
  async function answerSlash(p) {
    let answer = null;
    try {
      for (const fn of listeners.get("slash") ?? []) {
        const out = await fn(p.payload);
        if (out !== undefined && out !== null) {
          answer = out;
          break;
        }
      }
    } catch (e) {
      // A listener that throws refuses the command: the box stays as it was.
      console.error(e);
      return void call("request.answer", { rid: p.rid, ok: false, reason: String(e && e.message ? e.message : e) });
    }
    if (answer && answer.dialog) {
      const { dialog: o, answer: then } = answer;
      answer = null;
      cs.ui
        .dialog(o)
        .then((r) => (typeof then === "function" ? then(r) : null))
        .then((a) => onComposer(a, p.payload.composer))
        .catch((e) => console.error(e));
    }
    call("request.answer", { rid: p.rid, ok: true, value: plain(answer) });
  }
  // cs.ui.dialog: the promise of its answer, which is also its handle while it is up.
  let dialogSeq = 0;
  const dialog = (o) => {
    const opts = o ?? {};
    const id = "d" + ++dialogSeq;
    const surface = "~dialog-" + id;
    const check = "~validate-" + id;
    let validate = typeof opts.validate === "string" ? opts.validate : undefined;
    if (typeof opts.validate === "function") {
      handlers.set(check, (args) => opts.validate(args.data ?? {}, args.action));
      validate = check;
    }
    const offs = [];
    const result = call("ui.dialog", {
      id,
      title: opts.title,
      components: opts.components,
      data: opts.data,
      submitLabel: opts.submitLabel,
      cancelLabel: opts.cancelLabel,
      size: opts.size,
      actions: opts.actions,
      validate,
    }).finally(() => {
      handlers.delete(check);
      for (const off of offs) off();
    });
    return Object.assign(result, {
      id: surface,
      render: (components) => call("page.render", { page: surface, components }),
      data: (value, path) => call("page.data", { page: surface, path: path ?? "/", value }),
      on(event, fn) {
        const off = cs.on(event, (p) => {
          if (p && p.page === surface) return fn(event === "data" ? p.value : p);
        });
        offs.push(off);
        return off;
      },
      close: (action) => call("ui.dialogClose", { id, action: action ?? "cancel" }),
    });
  };
  async function answerRequest(r) {
    const fn = handlers.get(r.name);
    try {
      if (!fn) throw new Error("this plugin answers no " + r.name);
      call("request.answer", { rid: r.rid, ok: true, value: (await fn(r.args ?? {}, r.page ?? null)) ?? null });
    } catch (e) {
      call("request.answer", { rid: r.rid, ok: false, reason: String(e && e.message ? e.message : e), code: e && e.code ? String(e.code) : undefined });
    }
  }
  const hooks = new Map();
  async function runTool(c) {
    if (c.hook) {
      // The engine asking a hook: the answer goes back as JSON, an object or nothing.
      const hook = hooks.get(c.hook);
      let answer;
      try {
        if (!hook) throw new Error("this plugin has no handler for " + c.hook);
        const out = await hook(c.arguments ?? {});
        answer = { text: JSON.stringify(out && typeof out === "object" ? out : {}) };
      } catch (e) {
        answer = { text: String(e && e.message ? e.message : e), isError: true };
      }
      return void call("tools.answer", { requestId: c.requestId, result: answer });
    }
    const fn = tools.get(c.tool);
    let result;
    try {
      if (!fn) throw new Error("this plugin has no handler for " + c.tool);
      const out = await fn(c.arguments ?? {}, c.context ?? {});
      result = typeof out === "string" ? { text: out } : out && typeof out.text === "string" ? out : { text: JSON.stringify(out ?? null) };
    } catch (e) {
      result = { text: String(e && e.message ? e.message : e), isError: true };
    }
    call("tools.answer", { requestId: c.requestId, result });
  }
  const ws = { dir: null };
  const wsKey = (key, o) => (o && o.workspace ? "ws:" + (ws.dir ?? "") + ":" + key : key);
  const page = (id) => ({
    render: (components) => call("page.render", { page: id, components }),
    data: (value, path) => call("page.data", { page: id, path: path ?? "/", value }),
    count: (n, space) => call("page.count", { page: id, count: n ?? null, ...(space ? { space } : {}) }),
    marks: (marks, space) => call("page.marks", { page: id, space, marks: marks ?? [] }),
  });
  const cs = {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    page,
    handle(name, fn) {
      handlers.set(name, fn);
    },
    http: {
      async fetch(url, init) {
        const o = init ?? {};
        const body = o.body === undefined || typeof o.body === "string" ? o.body : JSON.stringify(o.body);
        const r = await call("host", { op: "fetch", url: String(url), method: o.method, headers: o.headers, body });
        return { ...r, ok: r.status >= 200 && r.status < 300, json: () => JSON.parse(r.body), text: () => r.body };
      },
    },
    secrets: {
      get: (key) => call("host", { op: "secretGet", key }),
      set: (key, value) => call("host", { op: "secretSet", key, value }),
      delete: (key) => call("host", { op: "secretSet", key, value: null }),
    },
    storage: {
      get: (key, o) => call("host", { op: "storageGet", key: wsKey(key, o) }),
      set: (key, value, o) => call("host", { op: "storageSet", key: wsKey(key, o), value }),
    },
    oauth: {
      signIn: (o) => call("host", { op: "oauth", authorizeUrl: o.authorizeUrl, callbackPath: o.callbackPath, state: o.state, pages: o.pages }),
      cancel: () => call("host", { op: "oauthCancel" }),
    },
    open: (url) => call("host", { op: "openUrl", url }),
    asset: (path) => call("host", { op: "file", path, as: "dataUrl" }),
    readFile: (path) => call("host", { op: "file", path, as: "text" }),
    ui: {
      notify: (kind, text, action, also) => call("ui.notify", { kind, text, action, also }),
      confirm: (o) => call("ui.confirm", o),
      dialog,
      prompt: (o) => call("ui.prompt", o ?? {}),
    },
    // The composer that invoked the plugin (a composer or slash event's composer, else the last one).
    composer: {
      insert: (text, o) => call("composer.edit", { op: "insert", text, composer: o && o.composer }),
      replace: (text, o) => call("composer.edit", { op: "replace", text, composer: o && o.composer }),
      send: (text, o) => call("composer.edit", { op: "send", text: text ?? null, composer: o && o.composer }),
    },
    workspace: { current: () => call("workspace.current", {}), list: () => call("workspace.list", {}) },
    threads: {
      list: (o) => call("threads.list", { allSpaces: !!(o && o.allSpaces) }),
      open: (id) => call("threads.open", { id }),
      start: (o) => call("threads.start", o),
      branches: (id) => call("threads.branches", { id }),
    },
    repos: { list: () => call("repos.list", {}) },
    // Teammates (bot.trigger in contributes.hooks): ask one for a turn; who-can-ask decides.
    team: {
      list: () => call("team.list", {}),
      // Opens the New teammate form, on a role's preset when given; the operator saves it or not.
      add: (o) => call("team.add", o && typeof o.role === "string" ? { role: o.role } : {}),
      trigger: (o) => call("team.trigger", { teammateId: o.teammateId, event: o.event, text: o.text }),
    },
    data: { query: (sql, params) => call("data.query", { sql, params: params ?? [] }) },
    badges: { set: (threadId, badge) => call("badges.set", { threadId, badge: badge ?? null }) },
    cards: {
      // A card above a teammate's or a thread's composer: { id, target: { kind, id }, components }.
      show: (o) => call("cards.show", { id: o.id, target: o.target, components: o.components }),
      clear: (id) => call("cards.clear", { id }),
    },
    agents: {
      // What the open workspace's agents are told in their brief: [{ for, slot?, text }].
      context: (entries) => call("host", { op: "publish", key: "agentContext:" + (ws.dir ?? ""), value: entries && entries.length ? entries : null }),
      // A note ahead of each message to teammate or thread [id]; null clears it.
      note: (id, text) => call("host", { op: "publish", key: "turnNote:" + id, value: text || null }),
    },
    tools: { handle: (name, fn) => void tools.set(name, fn) },
    // The engine's hooks the manifest lists in contributes.hooks: fn(payload) answers, quickly.
    hooks: { on: (name, fn) => void hooks.set(name, fn) },
    // The app's themes (permissions.themes): theme is theme_save's JSON; wallpaper a picked file's handle.
    themes: {
      list: () => call("themes.list", {}),
      save: (theme, o) => call("themes.save", { theme, wallpaper: o && o.wallpaper ? o.wallpaper : null, apply: Boolean(o && o.apply) }),
      apply: (key) => call("themes.apply", { key: key ?? null }),
      remove: (id) => call("themes.remove", { id }),
    },
    backdrops: { apply: (id) => call("backdrops.apply", { id: id ?? null }) },
    // Files the operator hands the plugin (permissions.files): handles, never paths.
    files: {
      pick: (o) => call("files.pick", { message: o && o.message, prompt: o && o.prompt, multiple: Boolean(o && o.multiple) }),
      image: (handle, o) => call("files.image", { handle, size: o && o.size }),
    },
    settings: { get: () => call("settings.get", {}) },
    icons: { pack: () => call("icons.pack", {}) },
    log: (...parts) => call("log", { text: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") }),
  };
  cs.on("workspace", (w) => (ws.dir = w ? w.dir : null));
  window.cs = Object.freeze(cs);
  window.addEventListener("error", (e) => cs.log("error:", e.message));
  window.addEventListener("unhandledrejection", (e) => cs.log("unhandled:", String(e.reason && e.reason.message ? e.reason.message : e.reason)));
})();
`;

/** A script's text made safe inside an inline `<script>`: no early close tag. */
const inline = (source: string) => source.replace(/<\/(script)/gi, "<\\/$1");

/** The frame's whole document for a plugin whose logic is [scripts], run in order. */
export function sandboxDocument(scripts: string[]): string {
  return [
    "<!doctype html><html><head><meta charset=\"utf-8\">",
    // Nothing leaves the frame but messages to the window: no fetch, no images, no frames.
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'\">",
    "</head><body>",
    `<script>${inline(SDK)}</script>`,
    ...scripts.map((s) => `<script>${inline(s)}\n</script>`),
    "</body></html>",
  ].join("");
}
