// Recognising a file named in a chat reply: inline code such as
// `src/App.jsx` or `lib/main.dart:42`, or a link target such as
// `/abs/app.py#L12`. Pure string work; whether the file is there is the
// engine's to say.

/** A path as an agent wrote it, with any line suffix taken off. */
export type FileRef = { path: string; line?: number };

/** The longest text taken as a path: anything longer is prose or data. */
const MAX_LENGTH = 400;

const DRIVE_LETTER = /^[A-Za-z]:[\\/]/;
const DRIVE_ANY = /^[A-Za-z]:/;
/** A network or device path: looking one up reaches out to the host, so it is never a link. */
const NETWORK = /^[\\/]{2}/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** `name.ext:12` reads as a URL with the scheme `name.ext`; it is a file. */
const FILE_WITH_LINE = /^[^:/\\]+\.[A-Za-z]\w*:\d/;

const LINE_SUFFIXES = [/#L(\d{1,9})(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/, /:(\d{1,9})(?::\d+)?(?:-\d+)?$/, /\((\d{1,9})(?:,\s*\d+)?\)$/];

/** Characters no path an agent cites contains: globs, braces, pipes, quotes. */
const REJECTED = /[*?{}<>|"`\n\r\t]/;
/** A last part with an extension that has a letter in it (`App.jsx`, `.gitignore`), not a version (`1.2.3`). */
const EXTENSION = /\.[\w-]*[A-Za-z][\w-]*$/;
/** Names with no extension, common enough to link on their own. */
const BARE_NAMES = new Set(["Dockerfile", "Makefile", "Gemfile", "Procfile", "Rakefile", "Brewfile", "Justfile", "Podfile", "LICENSE", "README", "CHANGELOG"]);

const isAbsolutePath = (path: string): boolean => path.startsWith("/") || path.startsWith("~/") || path.startsWith("~\\") || DRIVE_LETTER.test(path);

function decoded(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/**
 * Whether a link target names a file rather than a page. Such a target
 * never goes to the system's URL handler, which would run a script it
 * points at.
 */
export function isFileShapedHref(href: string): boolean {
  const text = decoded(href.trim());
  if (!text) return false;
  return DRIVE_ANY.test(text) || NETWORK.test(text) || FILE_WITH_LINE.test(text) || text.toLowerCase().startsWith("file:");
}

/**
 * Markdown whose `file:` link targets have their spaces percent-encoded.
 * Antigravity writes a link to a file under a folder with a space in its
 * name as it is, which markdown does not read as a link at all.
 */
export function encodeFileLinkSpaces(markdown: string): string {
  if (!markdown.includes("](file:")) return markdown;
  return markdown.replace(/\]\((file:\/\/[^)\n]* [^)\n]*)\)/g, (_, target: string) => `](${target.replaceAll(" ", "%20")})`);
}

/** The path of a `file:` URL with its `#L12` kept, or null for one on another host. */
function fileUrlPath(text: string): string | null {
  try {
    const url = new URL(text);
    if (url.protocol !== "file:" || (url.host && url.host !== "localhost")) return null;
    const path = decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, "$1");
    return `${path}${url.hash}`;
  } catch {
    return null;
  }
}

/**
 * `text` as a file reference, or null when it does not read as one. `href`
 * is a markdown link target, which arrives percent-encoded and may hold
 * spaces; inline code is taken as written, with spaces only in an absolute
 * path.
 */
export function parseFileRef(text: string, more: { href?: boolean } = {}): FileRef | null {
  let s = more.href ? decoded(text.trim()) : text;
  if (more.href && s.startsWith("<") && s.endsWith(">")) s = s.slice(1, -1);
  if (!s || s.length > MAX_LENGTH) return null;
  if (!more.href && /\s/.test(s) && !isAbsolutePath(s)) return null;
  if (s.toLowerCase().startsWith("file:")) {
    const path = fileUrlPath(s);
    if (path === null) return null;
    s = path;
  } else if (SCHEME.test(s) && !DRIVE_LETTER.test(s) && !FILE_WITH_LINE.test(s)) {
    return null;
  }
  if (s.startsWith("-") || NETWORK.test(s) || REJECTED.test(s)) return null;

  let line: number | undefined;
  for (const suffix of LINE_SUFFIXES) {
    const match = suffix.exec(s);
    if (!match) continue;
    line = Number(match[1]);
    s = s.slice(0, match.index);
    break;
  }
  if (line !== undefined && line < 1) line = undefined;
  if (!s) return null;

  const body = s.replace(/[\\/]$/, "");
  const folder = body !== s;
  if (!body || body === "~") return null;
  const parts = body.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1);
  if (!last) return null;
  if (!isAbsolutePath(s)) {
    const pathLike = parts.length > 1 || folder || EXTENSION.test(last) || BARE_NAMES.has(last);
    if (!pathLike || last === "." || last === "..") return null;
    // A fragment of a sentence, not a path: no letter anywhere.
    if (!/[A-Za-z]/.test(body)) return null;
  }
  return { path: body, line };
}
