/** Forward slashes on every platform: this is a label, not a path to paste. */
const SEPARATOR = "/";
const HOME_MARK = "~";
const ELLIPSIS = "…";
const KEEP_SEGMENTS = 2;

function split(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
}

/** Folds case: Windows paths arrive spelled both ways. */
function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function isUnderOrSame(segments: string[], ancestor: string[]): boolean {
  if (ancestor.length === 0 || segments.length < ancestor.length) return false;
  return ancestor.every((part, i) => same(part, segments[i]!));
}

function isUnder(segments: string[], ancestor: string[]): boolean {
  return segments.length > ancestor.length && isUnderOrSame(segments, ancestor);
}

/** [segments] as they are when short, else the deepest folder behind an ellipsis. */
function elide(segments: string[]): string[] {
  return segments.length <= KEEP_SEGMENTS ? segments : [ELLIPSIS, segments.at(-1)!];
}

/**
 * `displayPathForRow`: the folders holding [path], home-relative, so a repo
 * directly in home shows `~` and an account name is never shown.
 */
export function displayPathForRow(path: string, home: string | undefined): string {
  const segments = split(path);
  if (segments.length === 0) return "";
  const parent = segments.slice(0, -1);
  if (parent.length === 0) return "";
  const homeSegments = split(home ?? "");
  if (homeSegments.length > 0 && isUnderOrSame(parent, homeSegments)) {
    const rest = parent.slice(homeSegments.length);
    return rest.length === 0 ? HOME_MARK : [HOME_MARK, ...elide(rest)].join(SEPARATOR);
  }
  // Under another account's profile: drop the account segment and all before.
  if (homeSegments.length > 1) {
    const container = homeSegments.slice(0, -1);
    if (isUnder(parent, container)) {
      const rest = parent.slice(container.length + 1);
      return rest.length === 0 ? ELLIPSIS : [ELLIPSIS, ...elide(rest)].join(SEPARATOR);
    }
  }
  return [ELLIPSIS, parent.at(-1)!].join(SEPARATOR);
}

/**
 * `projectDisplayPath`: where a project sits, from the workspace root's own
 * name down to the folder holding it; outside the root, as a row has it.
 */
export function projectDisplayPath(path: string, workspaceRoot: string | undefined, home: string | undefined): string {
  const segments = split(path);
  if (segments.length === 0) return "";
  const rootSegments = split(workspaceRoot ?? "");
  // The root itself: its leaf, so the line does not start on the branch.
  if (rootSegments.length > 0 && segments.length === rootSegments.length && isUnderOrSame(segments, rootSegments)) return rootSegments.at(-1)!;
  if (isUnder(segments, rootSegments)) return [rootSegments.at(-1)!, ...segments.slice(rootSegments.length, -1)].join(SEPARATOR);
  return displayPathForRow(path, home);
}

/** An account's home as each system spells it: `/Users/<name>`, `/home/<name>`, `/root`, `C:\Users\<name>`. */
const ACCOUNT_HOME = /^(?:\/Users\/(?!Shared(?:[\\/]|$))[^/\\]+|\/home\/[^/\\]+|\/root|\/var\/home\/[^/\\]+|[A-Za-z]:[\\/]Users[\\/][^/\\]+)(?=[\\/]|$)/i;

/**
 * `homeRelative`: the whole of [path] with the home folder it is under shown
 * as `~`, so an account name is never shown. [home] is the machine's own when
 * known; a path from another computer is matched on how homes are spelled.
 */
export function homeRelative(path: string, home?: string): string {
  const segments = split(path);
  const homeSegments = split(home ?? "");
  if (homeSegments.length > 0 && isUnderOrSame(segments, homeSegments)) {
    return [HOME_MARK, ...segments.slice(homeSegments.length)].join(SEPARATOR);
  }
  const account = ACCOUNT_HOME.exec(path);
  if (!account) return segments.length === 0 ? "" : path.replace(/\\/g, SEPARATOR);
  const rest = split(path.slice(account[0].length));
  return [HOME_MARK, ...rest].join(SEPARATOR);
}
