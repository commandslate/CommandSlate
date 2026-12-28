// Phone access: the operator's threads on their own phone, over their own
// Tailscale network. Off until Settings > Phone turns it on.
//
// On, it runs the phone page's server on 127.0.0.1 (`server.ts`), a feed on
// an engine connection of its own (`feed.ts`), and one Tailscale Serve entry
// that brings the tailnet's HTTPS to that server (`tailscale.ts`). The app
// opens no port and touches no other entry. Everything here is told to
// Settings as one `PhoneStatus`.
//
// A second switch, also off until turned on, lets the phone app in with no
// Tailscale: one TLS listener on this computer's private address (`lan.ts`).
// That one does open a port, on that address alone.
import { join } from "node:path";
import type { Reply } from "../../engine/wire.ts";
import { PAIR_FRAGMENT, PIN_PARAM, type PhoneAction, type PhoneLanState, type PhoneState, type PhoneStatus } from "../../shared/phone.ts";
import { LOOPBACK } from "../gateway/security.ts";
import { type Forward, PhoneFeed, type PhoneStash } from "./feed.ts";
import type { SteadyAsk } from "./moves.ts";
import { lanAddress, lanIdentity, type LanIdentity } from "./lan.ts";
import { PAIRING_MS, PhonePairing } from "./pairing.ts";
import { PhonesStore } from "./phonesStore.ts";
import { startPreviewDoor, type PreviewDoor } from "./preview.ts";
import { startPhoneServer, type LanListener, type PhoneServer } from "./server.ts";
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
  /** The app's own prompt stash, for a phone's words alone. */
  stash?: PhoneStash;
  /** Opens a paired computer's port on this one's loopback, for a web app a thread runs there. */
  forward?: Forward;
  /** Asks an engine on the app's own connection, for what goes on when no phone is there. */
  ask?: SteadyAsk;
  /** Has the project in a folder here start its threads on a paired computer, by the store's id. */
  setHome?: (workspaceDir: string, environmentId: string) => void;
  tailscale?: Pick<Tailscale, "look" | "serve" | "unserve">;
  /** This computer's private address, null when it has none, and its certificate. */
  lan?: { address: () => Promise<string | null>; identity: () => LanIdentity };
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
  const lanNet = options.lan ?? { address: lanAddress, identity: () => lanIdentity(options.dataDir) };
  const store = new PhonesStore(options.dataDir);
  const pairing = new PhonePairing();
  const feed = new PhoneFeed(join(options.dataDir, "workspaces"), options.stash, options.forward, options.ask, undefined, options.setHome);
  let server: PhoneServer | null = null;
  let door: PreviewDoor | null = null;
  /** Where phones open a web app, without a scheme; null until the first is asked for. */
  let previewAddress: string | null = null;
  let unlink: (() => void) | null = null;
  let recheck: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let state: PhoneState = "off";
  let trouble: { detail?: string; fixUrl?: string } = {};
  let machine: string | undefined;
  /** What the server answers to; null while anything is in the way, when it answers nobody. */
  let address: string | null = null;
  let told = "";
  let lanState: PhoneLanState = "off";
  let lanDetail: string | undefined;
  let lanListener: LanListener | null = null;
  let identity: LanIdentity | null = null;
  const lanAt = () => (lanListener ? `${lanListener.host}:${lanListener.port}` : null);

  const status = (): PhoneStatus => {
    const at = pairing.view();
    return {
      on: store.on,
      state,
      ...trouble,
      ...(machine ? { machine } : {}),
      ...(address ? { address: `https://${address}/` } : {}),
      ...(at
        ? {
            pairing: {
              expiresAt: at.expiresAt,
              ...(at.code && address ? { link: `https://${address}/#${PAIR_FRAGMENT}${at.code}` } : {}),
              ...(at.code && lanAt() && identity ? { lanLink: `https://${lanAt()}/#${PAIR_FRAGMENT}${at.code}${PIN_PARAM}${identity.pin}` } : {}),
              ...(at.request ? { request: at.request } : {}),
            },
          }
        : {}),
      lan: { on: store.lan, state: lanState, ...(lanAt() ? { address: `https://${lanAt()}/` } : {}), ...(lanDetail ? { detail: lanDetail } : {}) },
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
    const common = { preview, address: () => address, pageDir: options.pageDir, photosDir: join(options.dataDir, "phone", "photos"), phones: store, pairing, feed, changed };
    // The last run's port, so what Serve points at still holds; else any free one.
    server = await startPhoneServer({ ...common, port: store.port }).catch((error: unknown) => {
      if (store.port === 0) throw error;
      return startPhoneServer({ ...common, port: 0 });
    });
    store.setPort(server.port);
    return server;
  };

  /**
   * A link for [phone] to open the web app on [target]. The door and its Serve
   * entry are made the first time one is asked for, so nothing more is served
   * until the operator opens a web app from their phone. Tailscale only: a
   * phone's browser cannot be told the local network listener's pin.
   */
  async function preview(phone: string, target: { port: number; path: string }): Promise<string | null> {
    if (!store.on || state !== "ready" || !machine || !server) return null;
    // Never this app's own listeners.
    if ([server.port, door?.port, lanListener?.port].includes(target.port)) return null;
    const paired = (id: string) => store.list().some((one) => one.id === id);
    await inTurn(async () => {
      if (!store.on || !machine) return;
      door ??= await startPreviewDoor({ port: store.previewPort, address: () => previewAddress, paired }).catch(() => startPreviewDoor({ port: 0, address: () => previewAddress, paired }));
      store.setPreviewPort(door.port);
      const entry = await tailscale.serve(`http://${LOOPBACK}:${door.port}`, store.preview, (made) => store.setPreview(made));
      previewAddress = entry.httpsPort === 443 ? machine : `${machine}:${entry.httpsPort}`;
    }).catch(() => {
      previewAddress = null;
      options.log("[phone] web apps could not be served");
    });
    if (!door || !previewAddress || target.port === door.port) return null;
    return `https://${previewAddress}${door.ticket(phone, target.port, target.path)}`;
  }
  /** Takes the web apps' Serve entry and door away. */
  const previewDown = async () => {
    previewAddress = null;
    if (store.preview) {
      await tailscale.unserve(store.preview).then(
        () => store.setPreview(undefined),
        () => undefined,
      );
    }
    await door?.close();
    door = null;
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

  /** With both ways in off, nothing is left running. */
  const rest = async () => {
    if (store.on || store.lan) return;
    clearInterval(recheck);
    recheck = undefined;
    unlink?.();
    unlink = null;
    // Last, so the Serve entry never points at a port something else could take.
    await server?.close();
    server = null;
    lanListener = null;
  };

  const down = async () => {
    clearTimeout(expiry);
    pairing.close();
    address = null;
    state = "off";
    trouble = {};
    await previewDown();
    await unserve();
    await rest();
  };

  /** Brings the local network's listener up on this computer's private address, and moves it when that address changes. */
  const lanUp = async () => {
    try {
      const host = await lanNet.address();
      if (!host || host !== lanListener?.host) {
        await lanListener?.close();
        lanListener = null;
      }
      if (!host) {
        lanState = "noNetwork";
        lanDetail = undefined;
      } else {
        if (!lanListener) {
          const made = (identity ??= lanNet.identity());
          const phones = await listening();
          // The last run's port, which every paired phone remembers; else any free one.
          lanListener = await phones.listenLan(host, store.lanPort, made).catch((error: unknown) => {
            if (store.lanPort === 0) throw error;
            return phones.listenLan(host, 0, made);
          });
          store.setLanPort(lanListener.port);
        }
        unlink ??= options.link(feed);
        lanState = "ready";
        lanDetail = undefined;
      }
    } catch (error) {
      lanListener = null;
      lanState = "failed";
      lanDetail = error instanceof Error ? error.message : String(error);
      options.log("[phone] local network failed");
    }
    for (const id of store.dropIdle()) server?.cut(id);
  };

  const lanDown = async () => {
    clearTimeout(expiry);
    pairing.close();
    await lanListener?.close();
    lanListener = null;
    lanState = "off";
    lanDetail = undefined;
    await rest();
  };

  // One at a time: each reads what Tailscale serves and then changes it.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const mine = last.then(work).finally(changed);
    last = mine.catch(() => undefined);
    return mine;
  };
  const rechecking = () => {
    recheck ??= setInterval(
      () =>
        void inTurn(async () => {
          if (store.on) await up();
          if (store.lan) await lanUp();
        }).catch(() => undefined),
      RECHECK_MS,
    );
  };
  const bringUp = () => {
    state = state === "ready" ? state : "starting";
    changed();
    rechecking();
    return inTurn(up);
  };
  const bringLanUp = () => {
    lanState = lanState === "ready" ? lanState : "starting";
    changed();
    rechecking();
    return inTurn(lanUp);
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
      case "lanOn":
        store.setLan(true);
        return bringLanUp();
      case "lanOff":
        store.setLan(false);
        return inTurn(lanDown);
      case "openPairing":
        if (state !== "ready" && lanState !== "ready") return;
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
        door?.cut(action.id);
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
      // The web apps' entry is made afresh when one is next asked for.
      if (store.preview) void inTurn(previewDown).catch(() => undefined);
      if (store.lan) void bringLanUp().catch(() => undefined);
    },
    heard: (reply) => feed.heard(reply),
    quit() {
      clearInterval(recheck);
      clearTimeout(expiry);
      address = null;
      feed.stop();
      previewAddress = null;
      if (store.preview && door && unserveNow(store.preview)) store.setPreview(undefined);
      void door?.close();
      if (store.serve && server && !unserveNow(store.serve)) options.log("[phone] the Tailscale Serve entry may still be there");
      void server?.close();
    },
  };
}
