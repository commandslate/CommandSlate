// The phone page's HTTP side, with no Electron in it so its checks are tested
// on their own (`server.test.ts`). It listens on 127.0.0.1 only, and Tailscale
// Serve, on this same computer, is what a phone reaches it through: Serve ends
// the HTTPS and hands the request on with the Host the phone asked for.
//
// Every request, in this order:
//
// - names the tailnet address in its Host. A page that rebinds a name to this
//   computer does not, and nor does anything opening the loopback port as such;
// - did not come through Funnel, which would be the internet;
// - for the page's own files, GET or HEAD: they are the same in every copy of
//   the app and hold no data;
// - for anything else, is a POST of JSON whose Origin is that same address,
//   so no other site's page can ask, and carries a paired phone's key in its
//   cookie, but for the two paths that pair one.
//
// A POST's answer is JSON, or for the live path a stream of events that ends
// when the phone is revoked. Nothing is answered with a CORS header.
//
// With phone access on the local network on (`lan.ts`), a second listener
// answers the phone app on one private address, over TLS with this computer's
// own certificate. It makes the same checks against that address, takes the
// same asks, and serves no page: a browser cannot check the certificate.
import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";

import { PHONE_PATHS, type PhoneAct, type PhoneDone, type PhoneNews, type PhoneRefusal } from "../../shared/phone.ts";
import { assertLoopback, LOOPBACK, named } from "../gateway/security.ts";
import { ALWAYS, refuse, rendererFile, TYPES } from "../gateway/server.ts";
import { Refused, type PhoneFeed } from "./feed.ts";
import { assertPrivate, type LanIdentity } from "./lan.ts";
import type { PhonePairing } from "./pairing.ts";
import { PHONE_IDLE_MS, type PhonesStore } from "./phonesStore.ts";
import { PhonePhotos } from "./photos.ts";
import { MAX_FILE_TEXT, MAX_PHOTO_TEXT, MAX_REPLY, phoneAct, whyNot } from "./policy.ts";

/** The `__Host-` prefix has the browser itself insist on Secure, this host alone and the whole site's path. */
export const COOKIE = "__Host-cs-phone";
/** A reply at its longest, in bytes, with room for its JSON. */
const MAX_BODY = MAX_REPLY * 4 + 4096;
/** A paired phone's ask may be a picture. */
// A saved file's text may be all escapes, so its room is counted at the JSON's worst.
const MAX_ACT_BODY = Math.max(MAX_BODY, MAX_PHOTO_TEXT + 4096, MAX_FILE_TEXT * 6 + 8192);
const BEAT_MS = 20_000;
/** Streams one phone may hold: a few tabs. The oldest gives way. */
const MAX_STREAMS = 4;
/** A phone this far behind is let go; its page connects again and reads afresh. */
const MAX_BEHIND = 8 * 1024 * 1024;
/** Unpaired or wrong asks taken in a minute before the rest wait: a guesser's, since a paired phone makes none. */
const MAX_BAD = 60;

/** How long what an ask made is kept for a phone that stopped waiting before it was answered. */
const UNHEARD_MS = 10 * 60_000;

const PAGE_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export type PhoneServerOptions = {
  /** Must be 127.0.0.1; anything else is refused before a socket opens. */
  host?: string;
  /** 0 for any free port. */
  port: number;
  /** The address phones open, without a scheme: the tailnet name, with its port when that is not 443. Null until it is known, when nothing is answered. */
  address: () => string | null;
  /** The phone page's build: `dist/phone`. */
  pageDir: string;
  /** Where a phone's pictures are kept. With none, no picture is taken. */
  photosDir?: string;
  phones: PhonesStore;
  pairing: PhonePairing;
  feed: Pick<PhoneFeed, "listen" | "act"> & Partial<Pick<PhoneFeed, "runTarget" | "takesPhotos">>;
  /** A link for [phone] to open the web app on [target]; null when no way in can carry it now. With none, no web app is opened. */
  preview?: (phone: string, target: { port: number; path: string }) => Promise<string | null>;
  /** Pairing or a phone's connection moved, so Settings should look again. */
  changed: () => void;
  now?: () => number;
};

/** The listener for phones on the local network, while it is open. */
export type LanListener = { readonly host: string; readonly port: number; close(): Promise<void> };

export type PhoneServer = {
  readonly port: number;
  /**
   * Answers the phone app at https://[host]:[port] with [identity]'s
   * certificate. [host] must be one private address; 0 is any free port.
   */
  listenLan(host: string, port: number, identity: LanIdentity): Promise<LanListener>;
  /** Whether [phone] has the page open now. */
  connected(phone: string): boolean;
  /** Tells [phone] it was removed, and ends its streams. */
  cut(phone: string): void;
  /** Ends every stream, telling them nothing: the pages try again. */
  hangUp(): void;
  close(): Promise<void>;
};

/** What to call a phone, from its browser's own words: enough to tell two apart, and nobody's to trust. */
export function deviceName(agent: string | undefined): string {
  const ua = agent ?? "";
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /EdgA?\/|EdgiOS\//.test(ua) ? "Edge" : /Firefox\/|FxiOS\//.test(ua) ? "Firefox" : /SamsungBrowser\//.test(ua) ? "Samsung Internet" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return [device, browser].filter(Boolean).join(", ");
}

/** The value of [name] among a Cookie header's; the first, as the browser sends the closest. */
function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The tailnet sign-in Serve says the request came from, shown beside the digits and never a way in. */
function tailnetUser(request: IncomingMessage): string | undefined {
  const login = request.headers["tailscale-user-login"];
  return typeof login === "string" && /^[\x21-\x7e]{1,200}$/.test(login) ? login : undefined;
}

class TooLong extends Error {}

async function jsonBody(request: IncomingMessage, most: number): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > most) throw new TooLong();
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

export async function startPhoneServer(options: PhoneServerOptions): Promise<PhoneServer> {
  const host = options.host ?? LOOPBACK;
  assertLoopback(host);
  const now = options.now ?? Date.now;
  const { phones, pairing, feed } = options;
  const photos = options.photosDir ? new PhonePhotos(options.photosDir, now) : null;
  /** Each phone's open streams, the oldest first, by how to end one. */
  const streams = new Map<string, Set<(news?: PhoneNews) => void>>();

  let bad = { since: 0, count: 0 };
  /** Counts one bad ask; true when there have been too many this minute. */
  const tooMany = (): boolean => {
    if (now() - bad.since > 60_000) bad = { since: now(), count: 0 };
    return ++bad.count > MAX_BAD;
  };

  const answer = (response: ServerResponse, status: number, body: object, headers: Record<string, string> = {}) =>
    response.writeHead(status, { ...ALWAYS, "Content-Type": TYPES[".json"]!, "Cache-Control": "no-store", ...headers }).end(JSON.stringify(body));
  const no = (response: ServerResponse, status: number, refused: PhoneRefusal, why?: string) => answer(response, status, { refused, ...(why ? { why } : {}) });
  const cookie = (value: string) => ({ "Set-Cookie": `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${PHONE_IDLE_MS / 1000}` });

  const servePage = async (request: IncomingMessage, response: ServerResponse, pathname: string) => {
    const file = await rendererFile(options.pageDir, pathname);
    if (!file) return refuse(response, 404);
    response.writeHead(200, {
      ...ALWAYS,
      "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Content-Security-Policy": PAGE_POLICY,
      "X-Frame-Options": "DENY",
    });
    if (request.method === "HEAD") return void response.end();
    createReadStream(file)
      .on("error", () => response.destroy())
      .pipe(response);
  };

  const begin = (request: IncomingMessage, response: ServerResponse, body: unknown, viaServe: boolean) => {
    if (tooMany()) return no(response, 429, "tooMany");
    // Only Serve's word for who asks is worth showing: on the local network the header is anyone's to write.
    const begun = pairing.begin((body as { code?: unknown } | null)?.code, deviceName(request.headers["user-agent"]), viaServe ? tailnetUser(request) : undefined);
    options.changed();
    return begun ? answer(response, 200, begun) : no(response, 403, "pairingClosed");
  };

  const wait = (response: ServerResponse, body: unknown) => {
    const at = pairing.collect((body as { claim?: unknown } | null)?.claim);
    if (at.state === "waiting") return answer(response, 200, { state: "waiting" });
    if (at.state === "approved") {
      const phone = phones.add(at.device);
      options.changed();
      return answer(response, 200, { state: "paired" }, cookie(phone.cookie));
    }
    if (at.state === "gone" && tooMany()) return no(response, 429, "tooMany");
    return no(response, 403, at.state === "refused" ? "refused" : "pairingClosed");
  };

  const live = (response: ServerResponse, phone: string, key: string, body: unknown) => {
    const thread = (body as { thread?: unknown } | null)?.thread;
    if (thread !== undefined && (typeof thread !== "string" || thread.length > 300)) return no(response, 400, "refused");
    response.writeHead(200, { ...ALWAYS, "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no", ...cookie(key) });
    const tell = (news: PhoneNews) => {
      if (response.writableLength > MAX_BEHIND) return end();
      response.write(`event: ${news.event}\ndata: ${JSON.stringify(news.data)}\n\n`);
    };
    const mine = streams.get(phone) ?? new Set();
    const end = (last?: PhoneNews) => {
      if (!mine.delete(end)) return;
      if (mine.size === 0) streams.delete(phone);
      clearInterval(beat);
      stop();
      if (last) response.write(`event: ${last.event}\ndata: ${JSON.stringify(last.data)}\n\n`);
      response.end();
      // One that takes nothing more is not waited for.
      setTimeout(() => response.destroy(), 1_000).unref();
      options.changed();
    };
    for (const oldest of mine) {
      if (mine.size < MAX_STREAMS) break;
      oldest();
    }
    mine.add(end);
    streams.set(phone, mine);
    // A beat keeps the way open, finds a phone that left, and counts as use while the page is on screen.
    const beat = setInterval(() => {
      if (!phones.signIn(key)) return end({ event: "revoked", data: {} });
      if (response.writableLength > MAX_BEHIND) return end();
      response.write(": beat\n\n");
    }, BEAT_MS);
    const stop = feed.listen({ ...(thread ? { thread } : {}), tell });
    response.on("close", () => end());
    options.changed();
  };

  // A start may clone for longer than a phone waits. The phone then asks
  // again, and must get what the first ask makes, never a second thread.
  const makings = new Map<string, Promise<PhoneDone>>();
  /** What [make] makes for [phone]'s [asked], or what the same ask it has not heard back from does. */
  const once = async (response: ServerResponse, phone: string, asked: PhoneAct, make: () => Promise<PhoneDone>): Promise<PhoneDone> => {
    if (asked.verb !== "start" && asked.verb !== "projectNew") return make();
    // Its pictures are sent again under other ids, so they are only counted.
    const key = JSON.stringify([phone, { ...asked, ...("photos" in asked ? { photos: asked.photos?.length } : {}) }]);
    const making = makings.get(key) ?? make();
    makings.set(key, making);
    const forget = () => void (makings.get(key) === making && makings.delete(key));
    try {
      const done = await making;
      if (response.destroyed) setTimeout(forget, UNHEARD_MS).unref();
      else forget();
      return done;
    } catch (error) {
      forget();
      throw error;
    }
  };

  const act = async (response: ServerResponse, phone: string, body: unknown) => {
    const asked = phoneAct(body);
    if (!asked) return no(response, 403, "refused", whyNot(body));
    try {
      if (asked.verb === "photo") {
        const photo = photos?.keep(phone, asked.data);
        return photo ? answer(response, 200, { photo }) : no(response, 403, "refused");
      }
      if (asked.verb === "preview") {
        if (!options.preview || !feed.runTarget) return no(response, 403, "refused");
        const link = await options.preview(phone, await feed.runTarget(asked.thread, asked.run));
        if (!phones.has(phone)) return no(response, 401, "unpaired");
        return link ? answer(response, 200, { preview: link }) : no(response, 409, "failed", "previews need Tailscale");
      }
      const done = await once(response, phone, asked, async () => {
        // Turned down before its pictures are spent.
        if ((asked.verb === "reply" || asked.verb === "start") && asked.photos) await feed.takesPhotos?.(asked);
        // Only pictures this very phone sent, each used once.
        const files = (asked.verb === "reply" || asked.verb === "start" || asked.verb === "mateSay") && asked.photos ? photos?.take(phone, asked.photos) : [];
        if (!files) throw new Refused("no such picture");
        return feed.act(asked, files);
      });
      // Removed while the engine worked: it hears nothing more.
      if (!phones.has(phone)) return no(response, 401, "unpaired");
      return answer(response, 200, done);
    } catch (error) {
      if (!phones.has(phone)) return no(response, 401, "unpaired");
      return no(response, error instanceof Refused ? 409 : 502, "failed", error instanceof Error ? error.message : undefined);
    }
  };

  const hangUp = () => {
    for (const mine of [...streams.values()]) for (const end of [...mine]) end();
  };

  /** The checks and the asks, for requests that came by [via]: its address, and whether the page is served that way. */
  const answering = (via: { address: () => string | null; page: boolean }) => (request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const address = via.address();
      if (!address || !named(request.headers.host, [address])) return refuse(response, 421);
      if (request.headers["tailscale-funnel-request"] !== undefined) return refuse(response, 403);
      const { pathname } = new URL(request.url ?? "/", `http://${LOOPBACK}`);
      if (request.method === "GET" || request.method === "HEAD") return pathname.startsWith("/api/") ? refuse(response, 405) : via.page ? servePage(request, response, pathname) : refuse(response, 404);
      if (request.method !== "POST") return refuse(response, 405);
      if (!(Object.values(PHONE_PATHS) as string[]).includes(pathname)) return refuse(response, 404);
      if (!named(request.headers.origin, [`https://${address}`])) return refuse(response, 403);
      if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return refuse(response, 415);

      const pairs = pathname === PHONE_PATHS.begin || pathname === PHONE_PATHS.wait;
      const key = cookieOf(request.headers.cookie, COOKIE);
      const phone = pairs ? null : phones.signIn(key);
      if (!pairs && !phone) return tooMany() ? no(response, 429, "tooMany") : no(response, 401, "unpaired");

      let body: unknown;
      try {
        // The larger size is a paired phone's alone.
        body = await jsonBody(request, pathname === PHONE_PATHS.act ? MAX_ACT_BODY : MAX_BODY);
      } catch (error) {
        return error instanceof TooLong ? refuse(response, 413) : refuse(response, 400);
      }
      if (pathname === PHONE_PATHS.begin) return begin(request, response, body, via.page);
      if (pathname === PHONE_PATHS.wait) return wait(response, body);
      if (!phone || !key) return refuse(response, 401);
      // Removed while its body came in.
      if (!phones.has(phone.id)) return no(response, 401, "unpaired");
      return pathname === PHONE_PATHS.live ? live(response, phone.id, key, body) : act(response, phone.id, body);
    })().catch(() => {
      if (!response.headersSent) refuse(response, 500);
      else response.destroy();
    });
  };

  const listen = (made: Server, port: number, at: string) =>
    new Promise<void>((done, fail) => {
      // Nothing here is upgraded; Node would leave such a socket open.
      made.on("upgrade", (_request, socket) => socket.destroy());
      made.once("error", fail);
      made.listen(port, at, () => {
        made.off("error", fail);
        done();
      });
    });

  const server: Server = createServer(answering({ address: options.address, page: true }));
  await listen(server, options.port, host);

  const lans = new Set<Server>();
  const listenLan = async (lanHost: string, lanPort: number, identity: LanIdentity): Promise<LanListener> => {
    assertPrivate(lanHost);
    let port = 0;
    const lan = createTlsServer({ key: identity.key, cert: identity.cert, minVersion: "TLSv1.2" }, answering({ address: () => (port ? `${lanHost}:${port}` : null), page: false }));
    await listen(lan, lanPort, lanHost);
    port = (lan.address() as AddressInfo).port;
    lans.add(lan);
    return {
      host: lanHost,
      port,
      close: () =>
        new Promise((done) => {
          lans.delete(lan);
          // Its phones' streams are on its sockets, and end with them.
          lan.close(() => done());
          lan.closeAllConnections();
        }),
    };
  };

  return {
    port: (server.address() as AddressInfo).port,
    listenLan,
    connected: (phone) => streams.has(phone),
    cut(phone) {
      for (const end of [...(streams.get(phone) ?? [])]) end({ event: "revoked", data: {} });
    },
    hangUp,
    close: () =>
      new Promise((done) => {
        hangUp();
        for (const lan of lans) {
          lan.close();
          lan.closeAllConnections();
        }
        lans.clear();
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
