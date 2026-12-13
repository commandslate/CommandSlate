// The gateway: the whole UI in the operator's own browser, in as many tabs as
// they like, beside the app's windows. Each tab is another window on the same
// main process and engine connection: it loads the renderer's build from
// `server.ts` and carries the bridge over a WebSocket, calling the same
// handlers an app window does (`../registry.ts`) under `policy.ts`'s rules.
//
// It starts on first use ("Open in browser") and stops with the app. Its
// token is new each run and lives only in memory and the address handed to
// the browser (after `#`, so it never travels in a request line or a
// referrer); nothing here logs it.
import { readFile, writeFile } from "node:fs/promises";

import type { BridgeEvent } from "../../shared/bridge.ts";
import { asCall, decodeMessage, encodeMessage, encodeOutput, type GatewayMessage } from "../../shared/gatewayProtocol.ts";
import type { Registry, TabCaller } from "../registry.ts";
import { tabRule, tabsHear } from "./policy.ts";
import { LOOPBACK, newSecret } from "./security.ts";
import { startGatewayServer, type GatewayServer } from "./server.ts";
import type { WsSocket } from "./ws.ts";

/** A tab this far behind on what it was sent is closed; its page reconnects and reads afresh. */
const MAX_BEHIND_BYTES = 32 * 1024 * 1024;

export type GatewayOptions = {
  registry: Pick<Registry, "call">;
  rendererDir: string;
  answerLocal: (request: Request) => Promise<Response>;
  /** Where the last run's port is kept, so a tab's saved state (its origin's storage) carries over. */
  portFile: string;
  log: (line: string) => void;
};

export type Gateway = {
  /** The address to open a tab at, the token in its fragment; starts the server on first call. */
  address(): Promise<string>;
  /** Hands [event] to every tab that should hear it. */
  broadcast(event: BridgeEvent): void;
  /** How many tabs are connected. */
  readonly tabs: number;
  stop(): Promise<void>;
};

export function createGateway(options: GatewayOptions): Gateway {
  const token = newSecret();
  const fileKey = newSecret();
  const tabs = new Map<number, { ws: WsSocket; caller: TabCaller }>();
  let lastTab = 0;
  let server: Promise<GatewayServer> | null = null;

  const send = (ws: WsSocket, message: GatewayMessage) => ws.sendText(encodeMessage(message));

  const deliver = (ws: WsSocket, event: BridgeEvent) => {
    if (ws.buffered > MAX_BEHIND_BYTES) return ws.close(1013, "too far behind");
    if (event.type === "output") ws.sendBinary(encodeOutput(event.sessionId, event.bytes));
    else send(ws, { event });
  };

  const open = (ws: WsSocket) => {
    const id = ++lastTab;
    const caller: TabCaller = { kind: "tab", id, tell: (event) => deliver(ws, event) };
    tabs.set(id, { ws, caller });
    options.log(`[gateway] tab ${id} connected (${tabs.size} open)`);
    send(ws, { hello: { tab: id, fileKey } });
    ws.onClose(() => {
      tabs.delete(id);
      options.log(`[gateway] tab ${id} closed (${tabs.size} open)`);
    });
    ws.onMessage((message) => {
      // A tab sends text only; bytes go inside a call as base64.
      if (typeof message !== "string") return ws.close(1003, "text only");
      let call;
      try {
        call = asCall(decodeMessage(message));
      } catch {
        call = null;
      }
      if (!call) return ws.close(1008, "not a call");
      const { id: callId, ch, args } = call;
      const reply = (message: GatewayMessage) => callId !== undefined && send(ws, message);
      const rule = tabRule(ch, args);
      if (rule.kind === "answer") return void reply({ id: callId!, ok: true, value: rule.value });
      if (rule.kind === "refuse") return void reply({ id: callId!, ok: false, error: rule.reason });
      options.registry.call(ch, caller, args).then(
        (value) => reply({ id: callId!, ok: true, value }),
        (error: unknown) => reply({ id: callId!, ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    });
  };

  const start = async (): Promise<GatewayServer> => {
    const common = { token, fileKey, rendererDir: options.rendererDir, answerLocal: options.answerLocal, onSocket: open };
    let saved = 0;
    try {
      const read = JSON.parse(await readFile(options.portFile, "utf8")) as { port?: unknown };
      if (typeof read.port === "number" && Number.isInteger(read.port) && read.port > 1024 && read.port < 65536) saved = read.port;
    } catch {
      // No port yet: any free one.
    }
    let started: GatewayServer;
    try {
      started = await startGatewayServer({ ...common, port: saved });
    } catch (error) {
      if (saved === 0) throw error;
      // Last run's port is taken now.
      started = await startGatewayServer({ ...common, port: 0 });
    }
    if (started.port !== saved) void writeFile(options.portFile, JSON.stringify({ port: started.port })).catch(() => undefined);
    options.log(`[gateway] serving the UI on http://${LOOPBACK}:${started.port}/`);
    return started;
  };

  return {
    async address() {
      server ??= start().catch((error: unknown) => {
        server = null;
        throw error;
      });
      const { port } = await server;
      return `http://${LOOPBACK}:${port}/#${token}`;
    },
    broadcast(event) {
      if (tabs.size === 0 || !tabsHear(event)) return;
      for (const { ws } of tabs.values()) deliver(ws, event);
    },
    get tabs() {
      return tabs.size;
    },
    async stop() {
      const running = server;
      server = null;
      if (running) await (await running.catch(() => null))?.close();
    },
  };
}
