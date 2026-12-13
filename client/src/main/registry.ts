// The bridge's handlers, written once. Each `CHANNEL` entry is registered
// here with the caller that asks: an app window (over ipcMain) or a browser
// tab (over the gateway's WebSocket, `gateway/`). Both doors call the same
// function, so a handler is never written twice.
//
// This file has no Electron import, so the registry is tested without the
// app; `handlers.ts` makes the app's one registry over ipcMain.
import type { WebContents } from "electron";

import type { BridgeEvent } from "../shared/bridge.ts";

/** An app window: the workspace window or a popped thread's. */
export type WindowCaller = { readonly kind: "window"; readonly sender: WebContents };

/** A browser tab on the gateway: no BrowserWindow, so it is told things through its socket. */
export type TabCaller = {
  readonly kind: "tab";
  /** This run's number for the tab, for logs and what it holds. */
  readonly id: number;
  /** Sends [event] to this tab only. */
  readonly tell: (event: BridgeEvent) => void;
};

/** Who is asking. */
export type Caller = WindowCaller | TabCaller;

// The arguments arrive from a page, so each handler checks its own; any[] lets
// a handler keep its parameters' declared types as before.
export type Handler = (caller: Caller, ...args: any[]) => unknown;

/** What ipcMain is to the registry: enough to register a window's door. */
export type IpcLike = {
  handle(channel: string, listener: (event: { sender: WebContents }, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: { sender: WebContents }, ...args: unknown[]) => void): unknown;
};

/** `invoke`: the caller waits for the answer. `send`: fire and forget. */
export type HandlerKind = "invoke" | "send";

export type Registry = {
  /** A channel the caller waits on (ipcMain.handle). */
  handle(channel: string, run: Handler): void;
  /** A channel nothing waits on (ipcMain.on). */
  on(channel: string, run: Handler): void;
  /** Whether [channel] has a handler, and of which kind. */
  kindOf(channel: string): HandlerKind | null;
  /** Runs [channel]'s handler for [caller]; a `send` channel answers undefined. Throws for a channel with none. */
  call(channel: string, caller: Caller, args: readonly unknown[]): Promise<unknown>;
  /** Every registered channel. */
  channels(): string[];
};

export function createRegistry(ipc: IpcLike): Registry {
  const entries = new Map<string, { kind: HandlerKind; run: Handler }>();
  const add = (channel: string, kind: HandlerKind, run: Handler) => {
    if (entries.has(channel)) throw new Error(`${channel} has a handler already`);
    entries.set(channel, { kind, run });
  };
  return {
    handle(channel, run) {
      add(channel, "invoke", run);
      ipc.handle(channel, (event, ...args) => run({ kind: "window", sender: event.sender }, ...args));
    },
    on(channel, run) {
      add(channel, "send", run);
      ipc.on(channel, (event, ...args) => void run({ kind: "window", sender: event.sender }, ...args));
    },
    kindOf: (channel) => entries.get(channel)?.kind ?? null,
    async call(channel, caller, args) {
      const entry = entries.get(channel);
      if (!entry) throw new Error(`no handler for ${channel}`);
      const value = await entry.run(caller, ...args);
      return entry.kind === "invoke" ? value : undefined;
    },
    channels: () => [...entries.keys()],
  };
}
