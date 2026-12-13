// A paired computer's loopback port, opened here (tun1): a dev server a
// thread runs over there, seen in this computer's Browser. Each port gets a
// listener on this computer's loopback (the same port number when it is
// free, so links still read the same); each connection to it opens a tunnel
// to the host's engine, which carries the bytes as input and output frames
// under the tunnel's id.

import { createServer, type Server, type Socket } from "node:net";

import type { AskHost } from "./hostFiles.ts";

export type Forwarded = { ok: true; port: number } | { ok: false; reason: string };

export interface TunnelDeps {
  readonly ask: AskHost;
  readonly input: (environmentId: string, tunnelId: string, data: Buffer) => void;
}

interface Listener {
  readonly server: Server;
  readonly port: number;
}

const OPEN_TIMEOUT_MS = 10_000;

export class HostTunnels {
  private readonly listeners = new Map<string, Promise<Listener>>();
  private readonly sockets = new Map<string, { readonly environmentId: string; readonly socket: Socket }>();

  constructor(private readonly deps: TunnelDeps) {}

  /** Listens here for the host's [port], answering the port here to open. */
  async forward(environmentId: string, port: number): Promise<Forwarded> {
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) return { ok: false, reason: "port is 1 to 65535" };
    const key = `${environmentId}\n${port}`;
    let listening = this.listeners.get(key);
    if (!listening) {
      listening = this.listen(environmentId, port);
      this.listeners.set(key, listening);
      listening.catch(() => this.listeners.delete(key));
    }
    try {
      return { ok: true, port: (await listening).port };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Output under a tunnel's id goes to its socket; true when it was one. */
  output(tunnelId: string, bytes: Buffer): boolean {
    const open = this.sockets.get(tunnelId);
    if (!open) return false;
    open.socket.write(bytes);
    return true;
  }

  /** The host's server hung up. */
  closed(tunnelId: string): void {
    const open = this.sockets.get(tunnelId);
    if (!open) return;
    this.sockets.delete(tunnelId);
    open.socket.end();
  }

  /** The host went away: its open tunnels go with it (the listeners stay, for when it is back). */
  dropConnections(environmentId: string): void {
    for (const [id, open] of this.sockets) {
      if (open.environmentId !== environmentId) continue;
      this.sockets.delete(id);
      open.socket.destroy();
    }
  }

  /** The host was unpaired: nothing of it stays open here. */
  forget(environmentId: string): void {
    this.dropConnections(environmentId);
    for (const [key, listening] of this.listeners) {
      if (!key.startsWith(`${environmentId}\n`)) continue;
      this.listeners.delete(key);
      void listening.then((l) => l.server.close()).catch(() => undefined);
    }
  }

  closeAll(): void {
    for (const key of [...this.listeners.keys()]) this.forget(key.split("\n")[0]);
  }

  private async listen(environmentId: string, port: number): Promise<Listener> {
    const server = createServer({ pauseOnConnect: true }, (socket) => void this.accept(environmentId, port, socket));
    const bound = (at: number) =>
      new Promise<number>((resolve, reject) => {
        const failed = (e: Error) => reject(e);
        server.once("error", failed);
        server.listen(at, "127.0.0.1", () => {
          server.off("error", failed);
          const address = server.address();
          resolve(typeof address === "object" && address ? address.port : at);
        });
      });
    // Its own number when free here, so the page's links read the same; any port otherwise.
    const local = await bound(port).catch(() => bound(0));
    return { server, port: local };
  }

  private async accept(environmentId: string, port: number, socket: Socket): Promise<void> {
    socket.setNoDelay(true);
    const answer = await this.deps.ask(environmentId, { type: "openTunnel", port }, OPEN_TIMEOUT_MS);
    if (!answer.ok || answer.reply.type !== "tunnelOpened") {
      socket.destroy();
      return;
    }
    const tunnelId = (answer.reply as { tunnelId: string }).tunnelId;
    if (socket.destroyed) {
      void this.deps.ask(environmentId, { type: "closeTunnel", tunnelId }, OPEN_TIMEOUT_MS);
      return;
    }
    this.sockets.set(tunnelId, { environmentId, socket });
    socket.on("data", (data: Buffer) => {
      if (data.length > 0) this.deps.input(environmentId, tunnelId, data);
    });
    // Done sending: an empty input frame ends the host's side of writing.
    socket.on("end", () => this.deps.input(environmentId, tunnelId, Buffer.alloc(0)));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (this.sockets.get(tunnelId)?.socket !== socket) return;
      this.sockets.delete(tunnelId);
      void this.deps.ask(environmentId, { type: "closeTunnel", tunnelId }, OPEN_TIMEOUT_MS);
    });
    socket.resume();
  }
}
