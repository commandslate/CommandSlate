// Phone access: the operator's threads on their own phone, over their own
// Tailscale network. Off until Settings > Environments turns it on.
//
// On, it runs the phone page's server on 127.0.0.1 (`server.ts`), a feed on
// an engine connection of its own (`feed.ts`), and one Tailscale Serve entry
// that brings the tailnet's HTTPS to that server (`tailscale.ts`). The app
// opens no port and touches no other entry. Everything here is told to
// Settings as one `PhoneStatus`.
import type { Reply } from "../../engine/wire.ts";
import { PAIR_FRAGMENT, type PhoneAction, type PhoneState, type PhoneStatus } from "../../shared/phone.ts";
import { LOOPBACK } from "../gateway/security.ts";
import { PhoneFeed } from "./feed.ts";
import { PAIRING_MS, PhonePairing } from "./pairing.ts";
import { PhonesStore } from "./phonesStore.ts";
import { startPhoneServer, type PhoneServer } from "./server.ts";
import { Tailscale, TailscaleTrouble, unserveNow } from "./tailscale.ts";

/** How often it looks at Tailscale again while on: signed out, renamed, HTTPS turned on, the entry removed. */
const RECHECK_MS = 60_000;

export type PhoneOptions = {
  dataDir: string;
  /** The phone page's build: `dist/phone`. */
  pageDir: string;
  /** Puts [feed] on the engine; the answer takes it off (`link.ts`). */
  link: (feed: PhoneFeed) => () => void;
  /** Settings should show [status] now. */
  changed: (status: PhoneStatus) => void;
  log: (line: string) => void;
  tailscale?: Pick<Tailscale, "look" | "serve" | "unserve">;
};

export type Phone = {
  do(action: PhoneAction): Promise<PhoneStatus>;
  /** Comes back on if it was on when the app last closed. */
  start(): void;
  /** What the engine told the app's own connection. */
  heard(reply: Reply): void;
  /** Takes the Serve entry away before the app goes. */
  quit(): void;
};

export function createPhone(options: PhoneOptions): Phone {
  const tailscale = options.tailscale ?? new Tailscale();
  const store = new PhonesStore(options.dataDir);
  const pairing = new PhonePairing();
  const feed = new PhoneFeed();
  let server: PhoneServer | null = null;
  let unlink: (() => void) | null = null;
  let recheck: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let state: PhoneState = "off";
  let trouble: { detail?: string; fixUrl?: string } = {};
  let machine: string | undefined;
  /** What the server answers to; null while anything is in the way, when it answers nobody. */
  let address: string | null = null;
  let told = "";

  const status = (): PhoneStatus => {
    const at = pairing.view();
    return {
      on: store.on,
      state,
      ...trouble,
      ...(machine ? { machine } : {}),
      ...(address ? { address: `https://${address}/` } : {}),
      ...(at ? { pairing: { expiresAt: at.expiresAt, ...(at.code && address ? { link: `https://${address}/#${PAIR_FRAGMENT}${at.code}` } : {}), ...(at.request ? { request: at.request } : {}) } } : {}),
      phones: store.list().map(({ id, name, pairedAt, lastUsedAt }) => ({ id, name, pairedAt, lastUsedAt, connected: server?.connected(id) ?? false })),
    };
  };
  const changed = () => {
    const now = status();
    const words = JSON.stringify(now);
    if (words === told) return;
    told = words;
    options.changed(now);
  };

  const fail = (error: unknown) => {
    address = null;
    server?.hangUp();
    const known = error instanceof TailscaleTrouble ? error : null;
    state = known?.state ?? "failed";
    const detail = known ? known.message : error instanceof Error ? error.message : String(error);
    trouble = { ...(detail ? { detail } : {}), ...(known?.fixUrl ? { fixUrl: known.fixUrl } : {}) };
    options.log(`[phone] ${state}`);
  };

  const listening = async (): Promise<PhoneServer> => {
    if (server) return server;
    const common = { address: () => address, pageDir: options.pageDir, phones: store, pairing, feed, changed };
    // The last run's port, so what Serve points at still holds; else any free one.
    server = await startPhoneServer({ ...common, port: store.port }).catch((error: unknown) => {
      if (store.port === 0) throw error;
      return startPhoneServer({ ...common, port: 0 });
    });
    store.setPort(server.port);
    return server;
  };

  /** Brings phone access up, or finds what stands in the way; the same again while it is up changes nothing. */
  const up = async () => {
    try {
      const seen = await tailscale.look();
      machine = seen.machine || undefined;
      if (seen.trouble) throw seen.trouble;
      const { port } = await listening();
      const entry = await tailscale.serve(`http://${LOOPBACK}:${port}`, store.serve, (made) => store.setServe(made));
      address = entry.httpsPort === 443 ? seen.machine : `${seen.machine}:${entry.httpsPort}`;
      unlink ??= options.link(feed);
      state = "ready";
      trouble = {};
    } catch (error) {
      fail(error);
    }
    for (const id of store.dropIdle()) server?.cut(id);
  };

  /** Takes away this app's Serve entry, if there is one; what stopped it is kept for Settings, and the entry for the next try. */
  const unserve = async () => {
    if (!store.serve) return;
    try {
      await tailscale.unserve(store.serve);
      store.setServe(undefined);
      trouble = {};
    } catch (error) {
      trouble = { detail: (error instanceof Error && error.message) || "tailscale" };
    }
  };

  const down = async () => {
    clearInterval(recheck);
    recheck = undefined;
    clearTimeout(expiry);
    pairing.close();
    address = null;
    state = "off";
    trouble = {};
    unlink?.();
    unlink = null;
    await unserve();
    // Last, so the entry never points at a port something else could take.
    await server?.close();
    server = null;
  };

  // One at a time: each reads what Tailscale serves and then changes it.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const mine = last.then(work).finally(changed);
    last = mine.catch(() => undefined);
    return mine;
  };
  const bringUp = () => {
    state = state === "ready" ? state : "starting";
    changed();
    recheck ??= setInterval(() => void inTurn(async () => void (store.on && (await up()))).catch(() => undefined), RECHECK_MS);
    return inTurn(up);
  };

  const act = async (action: PhoneAction): Promise<void> => {
    switch (action.do) {
      case "status":
        return;
      case "look":
        if (store.on) return inTurn(up);
        return inTurn(async () => {
          try {
            const seen = await tailscale.look();
            machine = seen.machine || undefined;
            if (seen.trouble) throw seen.trouble;
            state = "off";
            trouble = {};
          } catch (error) {
            fail(error);
          }
        });
      case "turnOn":
        store.setOn(true);
        return bringUp();
      case "turnOff":
        store.setOn(false);
        return inTurn(down);
      case "openPairing":
        if (state !== "ready") return;
        pairing.start();
        clearTimeout(expiry);
        expiry = setTimeout(changed, PAIRING_MS + 100);
        return;
      case "closePairing":
        clearTimeout(expiry);
        return pairing.close();
      case "answerPairing":
        pairing.answer(action.id, action.approve);
        return;
      case "revoke":
        store.revoke(action.id);
        server?.cut(action.id);
        return;
    }
  };

  return {
    async do(action) {
      await act(action);
      changed();
      return status();
    },
    start() {
      if (store.on) void bringUp().catch(() => undefined);
      // Left by a run that could not take it away.
      else if (store.serve) void inTurn(unserve).catch(() => undefined);
    },
    heard: (reply) => feed.heard(reply),
    quit() {
      clearInterval(recheck);
      clearTimeout(expiry);
      address = null;
      feed.stop();
      if (store.serve && server && !unserveNow(store.serve)) options.log("[phone] the Tailscale Serve entry may still be there");
      void server?.close();
    },
  };
}
