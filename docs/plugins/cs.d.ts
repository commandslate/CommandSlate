// The `cs` object a CommandSlate plugin's logic scripts run with, as types.
//
// Copy this file into your plugin (for example `types/cs.d.ts`) and add a
// `jsconfig.json` beside `plugin.json`:
//
//   { "compilerOptions": { "checkJs": true, "noEmit": true,
//       "target": "ES2022", "lib": ["ES2022", "WebWorker"], "types": [] },
//     "include": ["scripts/**/*.js", "types/cs.d.ts"] }
//
// then check the plugin with `npx -p typescript tsc -p jsconfig.json`. The
// scripts share one global scope and run in the order plugin.json's `main`
// lists them, in a sandboxed browser frame: timers, crypto, TextEncoder
// and btoa work, but there is no network, no storage and nothing on
// screen of its own. Everything else goes through `cs`. runtime.md is the
// prose reference; client/src/renderer/plugins/_lib/sdk.ts is the source.

export {};

declare global {
  /** A refusal thrown from a cs.handle handler carries its `code` to the component that asked. */
  interface Error {
    code?: string;
  }

  /** The SDK. Frozen; every call is checked against the plugin's plugin.json. */
  const cs: CS.Api;

  namespace CS {
    // ---- JSON -------------------------------------------------------------

    type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

    /** An A2UI v1.0 component: an id, the component's name, then its properties (page-catalog.md). */
    type Component = { id: string; component: string; [property: string]: unknown };

    /** An icon by name: a Lucide name, or a name in each of the app's packs. */
    type Icon = string | { lucide?: string; material?: string; phosphor?: string };

    type Audience = "thread" | "worker" | "teammate";

    // ---- What the app tells the plugin (cs.on) --------------------------------

    type Workspace = { dir: string; name: string; folders: string[] };

    type Events = {
      /** Once, after the scripts have run and the queued events are sent. */
      ready: { iconPack: IconPack };
      /** The open workspace, at start and whenever it changes; null with none open. */
      workspace: Workspace | null;
      /** The workspace's threads changed; read them with cs.threads.list(). */
      threads: null;
      /** The workspace's teammates changed; read them with cs.team.list(). Only with "bot.trigger" in contributes.hooks. */
      team: null;
      /** The operator saved the plugin's settings (null after a reset); read them with cs.settings.get(). */
      settings: Record<string, string | boolean> | null;
      /** The operator picked another icon pack in Settings > Icons. */
      iconPack: IconPack;
      /** A page of the plugin came on screen, or went. */
      pageShown: { page: string };
      pageHidden: { page: string };
      /** A deck widget of the plugin came on screen, or went. */
      widgetShown: { widget: string };
      widgetHidden: { widget: string };
      /**
       * A button, row or other control on a page, widget or card was pressed.
       * [page] is the surface's id (`card-<id>` for a card), [name] and
       * [context] what the component sent, [source] the component's id for an
       * A2UI action.
       */
      action: { page: string; name: string; context: Record<string, any>; source?: string };
      /** The operator typed or ticked on a surface: its whole data model, gathered over a moment. */
      data: { page: string; value: Record<string, any> };
      /** A command palette entry from contributes.commands was run. */
      command: { command: string };
      /** An item of contributes.menus was picked from the right-click menu of [target]. */
      menu: { id: string; where: MenuPlace; target: MenuTarget };
      /** A button of contributes.rowActions was pressed on a thread's row. */
      rowAction: { id: string; where: "thread"; target: ThreadTarget };
      /**
       * A button of contributes.composer was pressed. [composer] names that
       * box for cs.composer; [text] is what was typed in it, sent only with
       * permissions.threads.
       */
      composer: { id: string; where: ComposerPlace; target: ChatTarget | null; composer: string; text?: string };
      /**
       * A slash command of contributes.slashCommands was sent. The first
       * listener to return something answers it, within 4 s: see SlashAnswer.
       * Unanswered, the box stays as it was and the operator is told.
       */
      slash: { name: string; args: string; where: ComposerPlace; target: ChatTarget | null; composer: string };
    };

    // ---- Menus and composers (contributes.menus, rowActions, composer, slashCommands) ----

    type MenuPlace = "thread" | "message" | "file" | "repo" | "teammate" | "terminal";
    type ComposerPlace = "thread" | "teammate";

    /** [title], [branch] and [repos] only with permissions.threads. */
    type ThreadTarget = { kind: "thread"; id: string; title?: string; branch?: string | null; repos?: string[] };
    /**
     * A chat message: on a thread ([threadId]) or a teammate ([teammateId]).
     * [text] (the first 4000 characters; [capped] when there were more) only
     * with permissions.threads "read" or "write".
     */
    type MessageTarget = { kind: "message"; threadId?: string; teammateId?: string; messageId: string; role: "user" | "assistant"; text?: string; capped?: boolean };
    /** [path] as the workspace names it: `<repo>/<path in the repo>`. */
    type FileTarget = { kind: "file"; path: string; repo: string | null };
    /** [path] and [remote] only with permissions.threads. */
    type RepoTarget = { kind: "repo"; name: string; path?: string; remote?: string | null };
    type TeammateTarget = { kind: "teammate"; id: string; name: string };
    type TerminalTarget = { kind: "terminal"; id: string; title: string };
    type MenuTarget = ThreadTarget | MessageTarget | FileTarget | RepoTarget | TeammateTarget | TerminalTarget;

    /** The chat a composer is on: its thread, as a thread menu's target, or its teammate. */
    type ChatTarget = ThreadTarget | TeammateTarget;

    /**
     * What a slash listener returns: text in place of the command
     * (`replace`; `insert` does the same here), a message sent as the
     * operator's (`send`), a dialog whose result [answer] turns into one of
     * those, or nothing, which takes the command out of the box.
     */
    type SlashAnswer =
      | { replace: string }
      | { insert: string }
      | { send: string }
      | { dialog: DialogOptions; answer?: (result: DialogResult) => { replace?: string; insert?: string; send?: string } | null | undefined | Promise<{ replace?: string; insert?: string; send?: string } | null | undefined> }
      | null
      | undefined;

    /** Which composer cs.composer writes in: a composer or slash event's [composer]; the last that invoked the plugin when unset. */
    type ComposerOptions = { composer?: string };

    type IconPack = "lucide" | "material" | "phosphor";

    // ---- Pages ------------------------------------------------------------

    interface Surface {
      /** Adds or replaces components by id; the first render must hold the one with id "root". At most 1500 per call. */
      render(components: Component[]): Promise<null>;
      /** Writes [value] at JSON Pointer [path] of the surface's data model ("/" or none replaces it). */
      data(value: unknown, path?: string): Promise<null>;
      /** The count on the page's sidebar row; null or none clears it. With [space] (a space's dir), the row under that space, whether or not it is on screen. */
      count(n?: number | null, space?: string): Promise<null>;
      /** Up to four marks (images in the plugin's folder) on the page's sidebar row under the space whose dir is [space]; an empty list clears them. */
      marks(marks: { image: string; name?: string; color?: string }[], space: string): Promise<null>;
    }

    // ---- Network, secrets, storage -----------------------------------------

    type FetchInit = {
      method?: string;
      headers?: Record<string, string>;
      /** A string as is; anything else is sent as JSON. */
      body?: unknown;
    };

    type FetchResponse = {
      status: number;
      ok: boolean;
      headers: Record<string, string>;
      body: string;
      json(): any;
      text(): string;
    };

    type StorageOptions = {
      /** Keep the value for the open workspace only (a key of its own per workspace). */
      workspace?: boolean;
    };

    /** A theme as theme_save takes it: colour roles (`tokens`), single deck `colors`, `frame`, `backdrop`, `radius`, `font`. */
    type ThemeSpec = {
      id: string;
      name: string;
      dark: boolean;
      basedOn?: "light" | "carbon" | "slate" | "netrunner" | "mercury-dark";
      description?: string;
      tokens?: Record<string, string>;
      colors?: Record<string, string>;
      frame?: string;
      backdrop?: Record<string, unknown>;
      radius?: number;
      font?: { ui?: string; mono?: string };
    };

    type ThemeList = {
      current: string | null;
      builtIn: string[];
      saved: { id: string; key: string; name: string; dark: boolean }[];
    };

    /** A file the operator picked or dropped: an opaque handle, never its path. */
    type PickedFile = { handle: string; name: string; size: number | null; type: string };

    /** [pixels] is flat RGBA, row by row, at sampleWidth × sampleHeight; width and height are the image's own. */
    type PickedImage = { width: number; height: number; sampleWidth: number; sampleHeight: number; pixels: number[] };

    /** The words the browser shows after a sign-in. */
    type SignInPage = { title?: string; eyebrow?: string; heading?: string; body?: string };

    type SignIn = {
      /** The provider's https sign-in page, with your redirect_uri `http://127.0.0.1:8976<callbackPath>`. */
      authorizeUrl: string;
      /** A plain path such as `/integrations/my-plugin/callback`. */
      callbackPath: string;
      /** When given, a callback with another state, an error or no code is refused. */
      state?: string;
      pages?: { done?: SignInPage; failed?: SignInPage };
    };

    // ---- Notices and dialogs -----------------------------------------------

    type NoticeButton = { label: string };

    type Confirm = { title: string; body: string; confirm: string };

    /**
     * What a validate function answers: null or true closes the dialog, a
     * string keeps it open with that line, { error } the same, and { data }
     * merges into what the operator typed (and so into the result).
     */
    type DialogCheck = null | true | string | { error?: string; data?: Record<string, unknown> };

    type DialogOptions = {
      title: string;
      /** Page catalog components, one of them id "root"; drawn in the app's dialog with no page of the plugin open. */
      components: Component[];
      /** The dialog's data model to start with; inputs bound to it fill the result's data. */
      data?: Record<string, unknown>;
      /** "OK" when unset. */
      submitLabel?: string;
      /** "Cancel" when unset. */
      cancelLabel?: string;
      /** "small" when unset. */
      size?: "small" | "medium" | "large";
      /** Up to two more buttons in the dialog's foot; each closes it with its [name] as the action. */
      actions?: { name: string; label: string }[];
      /**
       * Asked on submit (and on an action from the foot) before the dialog
       * closes: a function, or the name of a cs.handle handler (given
       * { action, data }). Unanswered in 10 s, the dialog stays open and says so.
       */
      validate?: string | ((data: Record<string, any>, action: string) => DialogCheck | Promise<DialogCheck>);
    };

    /** "submit", "cancel" (Esc, the close button, Cancel, a crashed or disabled plugin) or a foot action's name, with the data as the operator left it. */
    type DialogResult = { action: "submit" | "cancel" | (string & {}); data: Record<string, any> };

    /** An open dialog: the promise of its result, and its surface while it is up. */
    interface Dialog extends Promise<DialogResult> {
      /** The dialog's surface id, as `page` in its action and data events. */
      id: string;
      render(components: Component[]): Promise<null>;
      data(value: unknown, path?: string): Promise<null>;
      /** Its own action and data events only; data's payload is the data model itself. */
      on(event: "action", fn: (payload: Events["action"]) => void): () => void;
      on(event: "data", fn: (value: Record<string, any>) => void): () => void;
      /** Closes it with [action] ("cancel" when unset). */
      close(action?: string): Promise<null>;
    }

    type Prompt = { title: string; label: string; placeholder?: string; value?: string; multiline?: boolean };

    // ---- Threads and repos -------------------------------------------------

    type Thread = {
      id: string;
      title: string;
      folders: string[];
      archived: boolean;
      /** "merged" or "abandoned"; null while open. */
      outcome: string | null;
      branches: { repo: string; branch: string; path: string; base: string | null }[];
      createdAt: string | null;
      /** The space it is in: its workspace's dir. */
      space: string | null;
      /** The agent's CLI: claude, codex, grok… */
      provider: string | null;
      /** The thread it is a sub-thread of. */
      parentId: string | null;
      coordinator: boolean;
      lastActiveAt: string | null;
      /** When its agent's last turn ended. */
      lastWorkedAt: string | null;
      /** How long its agents have worked, across sessions. */
      workedMs: number;
      /** What its agent said it waits on the operator for; cleared when the operator next writes. */
      needsYou: string | null;
      /** Its agent filed the work as done, with this note; cleared when its next turn starts. */
      finished: string | null;
      /** A sub-thread's last report to its orchestrator. */
      report: { text: string; at: string | null } | null;
      /** The app's live reading of it; null until the thread list has been read. */
      status: ThreadStatus | null;
      /** With permissions.git: its branches against their bases; null until read. */
      git?: ThreadGit | null;
      /** With permissions.git: its CI and pull or merge requests as last read; null when it has neither. */
      ci?: ThreadCi | null;
    };

    type ThreadStatus = {
      /** The thread list's group. */
      group: "needsYou" | "working" | "inReview" | "pinned" | "recent" | "withChanges" | "idle" | "archived";
      /**
       * The line its row shows: questions, needsYou, waiting, watching, conflicts
       * (merging its base would conflict), behindBase, ready (commits ahead of its
       * base, nothing in the way), merged, or worked.
       */
      kind: "questions" | "needsYou" | "waiting" | "watching" | "conflicts" | "behindBase" | "ready" | "merged" | "worked";
      /** Its agent is on a turn, or was a few seconds ago. */
      working: boolean;
      /** Its agent waits on a tool approval, a question or a repo it asked for. */
      waitingOnYou: boolean;
      /** No session runs; the next message wakes it. */
      asleep: boolean;
      /** Background work runs between turns (a monitor, a backgrounded command). */
      watching: boolean;
      /** Uncommitted files, or commits not merged. */
      hasChanges: boolean;
      /** A review sub-thread of it is open. */
      inReview: boolean;
    };

    type ThreadGit = {
      /** Commits on its branches not in their bases. */
      ahead: number;
      /** Commits on their upstreams not in its branches. */
      behind: number;
      /** Commits on the base not in the branch, for the worktree furthest behind. */
      behindBase: number;
      base: string | null;
      /** Uncommitted files. */
      changed: number;
      /** Files that would conflict merging its base in. */
      conflictFiles: string[];
      /** Other open threads whose commits meet this one's: overlap (both change the files) or conflict (merging them would). */
      overlaps: { threadId: string; kind: "overlap" | "conflict"; files: string[] }[];
      /** It made commits of its own and all are on its base (here or on origin: merged, rebased or squashed) or in a tag, nothing left uncommitted. */
      landed: boolean;
      /** Where it landed: `main`, `origin/main` or a tag's name. Empty until landed. */
      landedIn: string[];
    };

    type CiState = "failed" | "running" | "pending" | "passed" | "skipped";

    type ThreadCi = {
      /** The worst blocking state of every check. */
      state: CiState | null;
      repos: { repo: string; branch: string; state: CiState | null; checks: { name: string; state: CiState; url: string | null; allowedToFail: boolean }[] }[];
      /** Its pull or merge requests: the open one per repo, else the landed one its branch is at. */
      requests: { repo: string; number: number | null; url: string | null; into: string | null; merged: boolean; mergeRequest: boolean }[];
    };

    type StartThread = {
      title: string;
      /** The first message the thread's agent is sent. */
      brief: string;
      /** Repos by folder name or path; the first is the main one. */
      repos?: string[];
      /** false starts it at once; otherwise the operator sees the Start thread dialog and may change it. */
      dialog?: boolean;
      heading?: string;
      subtitle?: string;
      /** The dialog remembers the repos last picked under this key. */
      rememberKey?: string;
      /** The brief is asked of your cs.handle(name) as the dialog opens; [brief] stands in until it answers. */
      briefRequest?: { name: string; args?: unknown };
      briefPlaceholder?: string;
      /**
       * Makes it an orchestrator, which splits the work into sub-threads and
       * gathers their branches. Taken with dialog false or teammateId.
       */
      coordinator?: boolean;
      /**
       * Makes it this teammate's own thread, started at once with no dialog:
       * kept on the teammate as its start_thread keeps one, so it follows and
       * messages it and the sidebar nests it under the teammate's row. Only a
       * teammate of the open workspace whose threads start straight away
       * ("auto", a builder) may own one; any other is refused. With
       * orchestrator it also opens the group's pull request once the group is
       * clean, as a builder's orchestrators do.
       */
      teammateId?: string;
    };

    /** One of a thread's worktree checkouts as git has it now. */
    type RepoBranches = {
      /** The checkout's folder. */
      dir: string;
      branch: string;
      /** The branch it was cut from and merges into. */
      base: string;
      /** The branch's commit; null when git cannot read it. */
      head: string | null;
      /** origin has the branch. */
      onOrigin: boolean;
      /** The head is on origin's branch. */
      pushed: boolean;
      /** The branch is in its base, here or on origin. */
      inBase: boolean;
      /** Merging it into its base would change nothing: a squash merge landed it. */
      squashedIntoBase: boolean;
    };

    type Repo = {
      path: string;
      name: string;
      /** Added to the workspace, so a thread can work in it. */
      added: boolean;
      git: boolean;
      remote: string | null;
      defaultBranch: string | null;
      branch: string | null;
    };

    type Rows = {
      columns: string[];
      /** Each row in column order; a blob is { blob: size }. */
      rows: Json[][];
      /** Rows past the cap were left out. */
      truncated: boolean;
    };

    // ---- Thread rows, cards, agents ----------------------------------------

    type Badge = {
      label: string;
      text?: string;
      status?: string;
      color?: string;
      icon?: Icon;
      /** An image in the plugin's folder, drawn as a mask. */
      image?: string;
      imageColor?: string;
      title?: string;
      /** The work has landed: the row shows it merged. */
      merged?: boolean;
    };

    type Card = {
      /** Letters, digits and hyphens; its actions come back with page `card-<id>`. */
      id: string;
      target: { kind: "teammate" | "thread"; id: string };
      components: Component[];
    };

    /**
     * Text for the brief of the agents [for]. With slot "handOff" it is how a
     * teammate hands work on, in place of its threads section. [threadStart]
     * names which teammates by how their threads start; without it, those
     * that do not start threads themselves ("propose", "never"). A teammate
     * that does ("auto", a builder) keeps its threads section unless the entry
     * lists "auto"; it is then told to coordinate the work on an orchestrator
     * thread of its own once the ticket exists.
     */
    type AgentContext = { for: Audience[]; slot?: "handOff"; threadStart?: ("auto" | "propose" | "never")[]; text: string };

    // ---- Agent tools and hooks ---------------------------------------------

    type ToolContext = {
      role: string;
      paneId?: string;
      teammateId?: string;
      workspaceDir?: string;
      harness?: string;
    };

    /** What a tool handler may return: text, { text, isError }, or anything else as JSON. */
    type ToolResult = string | { text: string; isError?: boolean } | Json | undefined;

    type Hooks = {
      // ---- Asked: the engine waits up to 2.5 s for the answers ----
      /** Before a thread is made with no repos chosen. Answer { repos: [path] } to pick them, or {} to pass. */
      "thread.creating": { payload: { title: string; brief: string; provider: string }; answer: { repos?: string[] } };
      /**
       * Before an operator's turn goes to a thread's agent; [text] is what they typed. Answer { prepend } to put
       * context ahead of it, on the agent's copy only: at most 4000 characters, marked with the plugin's id.
       */
      "turn.sending": { payload: ThreadChange & { text: string }; answer: { prepend?: string } };
      /**
       * Before a thread's branches are pushed, card or not. Answer { block: reason } to stop it; the reason is shown
       * to the operator and the agent with the plugin's name. Late, thrown or anything else lets it go on.
       */
      "push.before": { payload: ThreadChange & { branches: { repo: string; branch: string; commits: number }[] }; answer: { block?: string } };
      /** Before a thread's requests are merged, card or not. Answer { block: reason } to stop it, as push.before. */
      "merge.before": {
        payload: ThreadChange & { method: "squash" | "merge" | "rebase"; requests: { repo: string; url: string; number: number }[] };
        answer: { block?: string };
      };

      // ---- Told: the answer is not read ----
      /** A thread or sub-thread was made; [repos] are its folders' paths. */
      "thread.created": { payload: ThreadChange & { repos: string[]; parentId?: string; ticket?: string }; answer: {} };
      /** A thread finished or merged. */
      "thread.finished": { payload: ThreadChange; answer: {} };
      /** A thread was archived, or brought back. */
      "thread.archived": { payload: ThreadChange & { archived: boolean }; answer: {} };
      /** A thread started waiting on the operator; [text] is the question or the card's title. Told at once. */
      "thread.needsYou": { payload: ThreadChange & { kind: NeedsYouKind; text: string }; answer: {} };
      /** A thread's agent ended a turn. Told at once. */
      "turn.ended": { payload: ThreadChange & { status: "done" | "failed" | "stopped" }; answer: {} };
      /** A thread's pull or merge requests grew; [requests] is all of them. */
      "pr.opened": { payload: ThreadChange & { requests: ThreadRequest[] }; answer: {} };
      /** A thread's request merged, or its branch landed; told once. */
      "pr.merged": { payload: ThreadChange & { requests: ThreadRequest[] }; answer: {} };
      /** A thread's checks turned failed; [failing] names them. */
      "check.failed": { payload: ThreadChange & { failing: string[] }; answer: {} };
      /** A thread's checks turned green after having failed; [passing] names them. */
      "check.passed": { payload: ThreadChange & { passing: string[] }; answer: {} };
      /** A thread's Run Tools target exited non-zero on its own (a stop is not a failure). Told at once. */
      "run.failed": { payload: ThreadChange & { target: string; exitCode: number }; answer: {} };
    };

    /** What a thread waits on the operator for: a question, a plan to approve, a tool to allow, a repo or project to add, a push or merge card. */
    type NeedsYouKind = "question" | "planApproval" | "permission" | "repoRequest" | "confirm";

    type ThreadRequest = { repo: string | null; url: string | null };

    /** The thread a told hook is about; [teammateId] when a teammate started it. */
    type ThreadChange = { threadId: string; title: string; teammateId?: string };

    type TeamMember = { id: string; name: string; role: string | null };

    // ---- The API ----------------------------------------------------------

    interface Api {
      /** Listens for [event]; returns a function that stops listening. */
      on<E extends keyof Events>(event: E, fn: (payload: Events[E]) => void | Promise<void>): () => void;

      /** A page, deck widget or card surface of the plugin, by id. */
      page(id: string): Surface;

      /**
       * Answers a component's request [name] (an ItemDetail's "detail",
       * "move", "comment", "moveTargets"; a NewItemDialog's "teams", "labels",
       * "defaultTeam"; a briefRequest). [page] is the surface asking. Throw to
       * refuse; an error's `code` goes with it. Unanswered after 60 s, it fails.
       */
      handle(name: string, fn: (args: any, page: string | null) => unknown | Promise<unknown>): void;

      http: {
        /** https to a host in permissions.hosts; at most 8 MB back. Rejects only when it cannot be sent. */
        fetch(url: string, init?: FetchInit): Promise<FetchResponse>;
      };

      /** Encrypted with the OS keychain; needs permissions.secrets or a secret setting. */
      secrets: {
        get(key: string): Promise<string | null>;
        set(key: string, value: string): Promise<null>;
        delete(key: string): Promise<null>;
      };

      /** JSON kept for the plugin, 4 MB in all; setting null removes a key. */
      storage: {
        get<T = any>(key: string, options?: StorageOptions): Promise<T | null>;
        set(key: string, value: unknown, options?: StorageOptions): Promise<null>;
      };

      /** A browser sign-in through the app's loopback listener; needs permissions.oauth. */
      oauth: {
        /** Resolves with the callback's query (code, state, …); rejects when refused, cancelled or after 5 minutes. */
        signIn(options: SignIn): Promise<Record<string, string>>;
        cancel(): Promise<null>;
      };

      /** Opens an http or https page in the operator's browser. */
      open(url: string): Promise<null>;
      /** An image in the plugin's folder (svg png jpg gif webp) as a data URL; null when missing. */
      asset(path: string): Promise<string | null>;
      /** A text file in the plugin's folder; null when missing. */
      readFile(path: string): Promise<string | null>;

      ui: {
        /** A toast; resolves with the button pressed, or null once it has gone (30 s at most). */
        notify(kind: "success" | "warning" | "error", text: string, action?: NoticeButton, also?: NoticeButton): Promise<"action" | "also" | null>;
        /** The app's own confirmation dialog. */
        confirm(options: Confirm): Promise<boolean>;
        /** A form in the app's dialog, naming the plugin; one plugin dialog is up at a time and the rest wait their turn. */
        dialog(options: DialogOptions): Dialog;
        /** One line (or [multiline] text) asked in the app's dialog: what was typed, or null when cancelled. */
        prompt(options: Prompt): Promise<string | null>;
      };

      /**
       * The composer that invoked the plugin (a composer button, a slash
       * command), for 10 minutes and while it stays on that chat. Rejects
       * once it has gone.
       */
      composer: {
        /** At the caret, in place of any selection. */
        insert(text: string, options?: ComposerOptions): Promise<null>;
        replace(text: string, options?: ComposerOptions): Promise<null>;
        /** Sends [text] as the operator's message, or what is in the box without it; false when the chat refused it. */
        send(text?: string, options?: ComposerOptions): Promise<boolean>;
      };

      workspace: {
        current(): Promise<Workspace | null>;
        /** Every space. */
        list(): Promise<{ dir: string; name: string }[]>;
      };

      /** Needs permissions.threads ("write" to start one; git for branches). */
      threads: {
        /** The open space's threads; with [allSpaces], every space's as last read. */
        list(options?: { allSpaces?: boolean }): Promise<Thread[]>;
        /** Shows the thread; an unknown id does nothing. */
        open(id: string): Promise<null>;
        /** The new thread's id, or null (undefined with no workspace) when the operator cancelled. */
        start(options: StartThread): Promise<string | null | undefined>;
        branches(id: string): Promise<RepoBranches[]>;
      };

      /** The open workspace's repos, added and found; needs permissions.threads. */
      repos: {
        list(): Promise<Repo[]>;
      };

      /** One read-only SQL statement over the operator's CommandSlate database; needs permissions.data "read". */
      data: {
        query(sql: string, params?: Json[]): Promise<Rows>;
      };

      /** A line on a thread's row; null clears it. Needs contributes.threadBadges. */
      badges: {
        set(threadId: string, badge: Badge | null): Promise<null>;
      };

      /** Cards above a teammate's or thread's composer, 20 at most; needs contributes.cards. */
      cards: {
        show(card: Card): Promise<null>;
        clear(id: string): Promise<null>;
      };

      /** Needs contributes.agentContext. */
      agents: {
        /** What the open workspace's agents are told in their brief; an empty list clears it. */
        context(entries: AgentContext[] | null): Promise<null>;
        /** A note ahead of each message to teammate or thread [id]; empty clears it. */
        note(id: string, text: string | null): Promise<null>;
      };

      /** Answers the tools in contributes.agentTools. A throw is an error result the agent sees. */
      tools: {
        handle(name: string, fn: (args: any, context: ToolContext) => ToolResult | Promise<ToolResult>): void;
      };

      /** Answers the hooks in contributes.hooks, within 2.5 s. */
      hooks: {
        on<H extends keyof Hooks>(name: H, fn: (payload: Hooks[H]["payload"]) => Hooks[H]["answer"] | Promise<Hooks[H]["answer"]>): void;
      };

      /** The open workspace's teammates; needs "bot.trigger" in contributes.hooks. */
      team: {
        list(): Promise<TeamMember[]>;
        /**
         * Opens the app's New teammate form, starting from [role]'s preset
         * ("builder", "scoper", ...) when given. Nothing is made until the
         * operator saves it; the team event then says the team changed.
         * Rejects with no workspace open, or where the team can't be changed.
         */
        add(options?: { role?: string }): Promise<null>;
        /**
         * Asks teammate [teammateId] for a turn on [text] (4000 characters kept).
         * "started" when its who-can-ask lists this plugin; "refused" when it
         * does not, and the ask waits on its Home for the operator. Rejects
         * when the teammate is busy or unknown.
         */
        trigger(options: { teammateId: string; text: string; event?: string }): Promise<{ status: "started" | "refused" }>;
      };

      /** The app's themes; needs permissions.themes. */
      themes: {
        /** The theme worn now (null for Default), the built-in keys, and the saved themes. */
        list(): Promise<ThemeList>;
        /**
         * Saves [theme] (theme_save's JSON) under its id, replacing one of the same id. [wallpaper] is a
         * picked file's handle, copied in as the theme's own backdrop image. Rejects with every problem.
         */
        save(theme: ThemeSpec, options?: { wallpaper?: string; apply?: boolean }): Promise<{ key: string }>;
        /** Wears a theme by key (`custom.<id>`, a built-in or scene key), or Default for null. */
        apply(key: string | null): Promise<null>;
        /** Deletes a saved theme by id with its wallpaper; one being worn goes back to Default. */
        remove(id: string): Promise<null>;
      };

      /** The backdrop behind the app; needs permissions.themes. */
      backdrops: {
        /** A saved backdrop's id, "off" for none, or null to show the theme's own. */
        apply(id: string | null): Promise<null>;
      };

      /** Files the operator hands the plugin; needs permissions.files. A handle reads only for this plugin. */
      files: {
        /** Opens the system's file picker; the files chosen, or [] when cancelled. */
        pick(options?: { message?: string; prompt?: string; multiple?: boolean }): Promise<PickedFile[]>;
        /** A picked image's pixels, scaled so its longer side is at most [size] (default 96, at most 256). */
        image(handle: string, options?: { size?: number }): Promise<PickedImage>;
      };

      settings: {
        /** contributes.settings' values (secrets left out), defaults filled in. */
        get(): Promise<Record<string, string | boolean>>;
      };

      icons: {
        pack(): Promise<IconPack>;
      };

      /** To the window's console as `[plugin <id>]`; a line starting "error:" marks the plugin failed in Settings > Plugins. */
      log(...parts: unknown[]): Promise<null>;
    }
  }
}
