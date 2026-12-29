// A voice call's way in: a LiveKit room on this computer, and a token for it.
// `voice/dev.mjs` runs the server and leaves its address (`call.json`) and its
// key (`livekit-keys.yaml`) in the data folder's `voice/`; the key stays in
// this process, and the window gets a token that opens one room for an hour.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { VoiceCallJoin } from "../../shared/bridge.ts";

const TOKEN_SECONDS = 60 * 60;

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A LiveKit access token: a JWT signed with the server's secret, granting one participant one room. */
export function roomToken(apiKey: string, apiSecret: string, room: string, identity: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const claims = { iss: apiKey, sub: identity, nbf: seconds - 10, exp: seconds + TOKEN_SECONDS, video: { roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: true } };
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
  return `${body}.${createHmac("sha256", apiSecret).update(body).digest("base64url")}`;
}

/** A call may only be to this computer: the key never signs a token for a server somewhere else. */
function loopback(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "ws:" || protocol === "wss:") && (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]");
  } catch {
    return false;
  }
}

/** A new room and its token, or `notSetUp` while the voice stack has left no address or key. */
export function joinVoiceCall(dataDir: string): VoiceCallJoin {
  try {
    const dir = join(dataDir, "voice");
    const { url } = JSON.parse(readFileSync(join(dir, "call.json"), "utf8")) as { url?: unknown };
    const [apiKey, apiSecret] = readFileSync(join(dir, "livekit-keys.yaml"), "utf8").trim().split(/:\s*/);
    if (typeof url !== "string" || !loopback(url) || !apiKey || !apiSecret) return { state: "notSetUp" };
    // A room of its own each call, so the agent is sent to every one.
    const room = `cs-call-${randomUUID()}`;
    return { state: "ready", url, token: roomToken(apiKey, apiSecret, room, "operator") };
  } catch {
    return { state: "notSetUp" };
  }
}
