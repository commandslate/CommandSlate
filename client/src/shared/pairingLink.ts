// The link form of a pairing code (env1): `commandslate://pair?code=cs-pair-v1:...`.
// It carries the code and nothing else, so it is as single-use and as
// short-lived as the code. Opening one never pairs by itself: the app shows
// which computer it names and the operator presses Pair.
//
// Read by the main process (the OS hands it the link) and the renderer (the
// paste field and the preview), so nothing here needs Node.

/** The scheme the packaged app registers with the OS. */
export const APP_LINK_SCHEME = "commandslate";

const PAIRING_PREFIX = "cs-pair-v1:";

/** Whether [raw] is one of this app's links, whatever it asks for. */
export const isAppLink = (raw: string): boolean => raw.trim().toLowerCase().startsWith(`${APP_LINK_SCHEME}:`);

/** The link that opens CommandSlate on Settings > Environments with [code] filled in. */
export const pairingLinkOf = (code: string): string => `${APP_LINK_SCHEME}://pair?code=${encodeURIComponent(code.trim())}`;

/**
 * The pairing code in [raw]: a pairing link's, or [raw] itself when it is no
 * link of this app's. Null for a link that asks for anything but pairing.
 */
export function pairingCodeOf(raw: string): string | null {
  const trimmed = raw.trim();
  if (!isAppLink(trimmed)) return trimmed || null;
  try {
    const link = new URL(trimmed);
    // `commandslate://pair?...` names the host `pair`; `commandslate:pair?...` the path.
    const place = (link.host || link.pathname).replace(/^\/+|\/+$/g, "").toLowerCase();
    return place === "pair" ? link.searchParams.get("code")?.trim() || null : null;
  } catch {
    return null;
  }
}

/** What a pairing code says of the computer it pairs with, for the operator to read before pairing. */
export type PairingPreview = { hostName: string; address: string; expiresAt: number };

/** Reads [raw] (a code or its link) for show only; the main process checks it in full when it pairs. Null when it is no pairing code. */
export function pairingPreviewOf(raw: string): PairingPreview | null {
  const code = pairingCodeOf(raw);
  if (!code?.startsWith(PAIRING_PREFIX)) return null;
  try {
    const body = code.slice(PAIRING_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (typeof parsed.host !== "string" || !parsed.host || typeof parsed.port !== "number") return null;
    return {
      hostName: typeof parsed.hostName === "string" && parsed.hostName ? parsed.hostName : parsed.host,
      address: `${parsed.host}:${parsed.port}`,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
    };
  } catch {
    return null;
  }
}
