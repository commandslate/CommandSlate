// A cookie file the operator exported from their own browser, as the cookies
// the Browser's jar takes. Two shapes are read: Netscape `cookies.txt` (curl,
// "Get cookies.txt") and the JSON array cookie-editor extensions write.
import type { CookiesSetDetails } from "electron";

/** The most cookies one file may bring: a jar's worth, not a disk's. */
export const MAX_COOKIES = 5000;

const SAME_SITE: Record<string, CookiesSetDetails["sameSite"]> = {
  no_restriction: "no_restriction",
  none: "no_restriction",
  lax: "lax",
  strict: "strict",
};

type Loose = { domain?: unknown; name?: unknown; value?: unknown; path?: unknown; secure?: unknown; httpOnly?: unknown; expirationDate?: unknown; expires?: unknown; sameSite?: unknown; session?: unknown };

/** One cookie, or null when it names no host or no name, or its host is not a plain one. */
function cookie(from: { domain: string; name: string; value: string; path: string; secure: boolean; httpOnly: boolean; expires?: number; sameSite?: string }): CookiesSetDetails | null {
  const host = from.domain.replace(/^\./, "").toLowerCase();
  if (!from.name || !host || !/^[a-z0-9.-]+$/.test(host)) return null;
  const path = from.path.startsWith("/") ? from.path : "/";
  const sameSite = from.sameSite ? SAME_SITE[from.sameSite.toLowerCase()] : undefined;
  return {
    // A `__Secure-` or `__Host-` name is only ever set over https.
    url: `${from.secure || from.name.startsWith("__") ? "https" : "http"}://${host}${path}`,
    name: from.name,
    value: from.value,
    path,
    secure: from.secure,
    httpOnly: from.httpOnly,
    // A leading dot is a cookie for the subdomains too; none is the one host's alone.
    ...(from.domain.startsWith(".") && !from.name.startsWith("__Host-") && { domain: from.domain.toLowerCase() }),
    // A session cookie has no date, and stays until the Browser's data is cleared.
    ...(from.expires && from.expires > 0 && { expirationDate: from.expires }),
    // Chromium refuses SameSite=None on a cookie that is not Secure.
    ...(sameSite && (sameSite !== "no_restriction" || from.secure) && { sameSite }),
  };
}

function fromJson(text: string): (CookiesSetDetails | null)[] {
  const parsed: unknown = JSON.parse(text);
  const rows: unknown = Array.isArray(parsed) ? parsed : (parsed as { cookies?: unknown } | null)?.cookies;
  if (!Array.isArray(rows)) throw new Error("not a list of cookies");
  return rows.slice(0, MAX_COOKIES).map((row: Loose | null) => {
    if (!row || typeof row.domain !== "string" || typeof row.name !== "string") return null;
    const date = typeof row.expirationDate === "number" ? row.expirationDate : typeof row.expires === "number" ? row.expires : undefined;
    return cookie({
      domain: row.domain,
      name: row.name,
      value: typeof row.value === "string" ? row.value : "",
      path: typeof row.path === "string" ? row.path : "/",
      secure: row.secure === true,
      httpOnly: row.httpOnly === true,
      expires: row.session === true ? undefined : date,
      sameSite: typeof row.sameSite === "string" ? row.sameSite : undefined,
    });
  });
}

function fromNetscape(text: string): (CookiesSetDetails | null)[] {
  const rows: (CookiesSetDetails | null)[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // curl marks an HttpOnly cookie by this prefix on an otherwise ordinary line.
    const httpOnly = raw.startsWith("#HttpOnly_");
    const line = httpOnly ? raw.slice("#HttpOnly_".length) : raw;
    if (!line.trim() || (line.startsWith("#") && !httpOnly)) continue;
    const [domain, , path, secure, expires, name, value] = line.split("\t");
    if (domain === undefined || name === undefined) {
      rows.push(null);
      continue;
    }
    rows.push(cookie({ domain, name, value: value ?? "", path: path ?? "/", secure: secure === "TRUE", httpOnly, expires: Number(expires) || undefined }));
    if (rows.length >= MAX_COOKIES) break;
  }
  return rows;
}

/**
 * The cookies in [text] and how many of its rows were not one. Throws when
 * the text is neither shape, or holds no row at all.
 */
export function readCookieFile(text: string): { cookies: CookiesSetDetails[]; skipped: number } {
  const body = text.replace(/^\uFEFF/, "").trim();
  const rows = body.startsWith("[") || body.startsWith("{") ? fromJson(body) : fromNetscape(body);
  if (rows.length === 0) throw new Error("no cookies in the file");
  const cookies = rows.filter((row): row is CookiesSetDetails => row !== null);
  return { cookies, skipped: rows.length - cookies.length };
}
