// A voice call's way in: a token for a LiveKit room on this computer. The
// server's key (`livekit-keys.yaml` in the data folder's `voice/`) stays in
// this process, and the window gets a token that opens one room for an hour.
import { createHmac } from "node:crypto";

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
export function loopback(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "ws:" || protocol === "wss:") && (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]");
  } catch {
    return false;
  }
}
