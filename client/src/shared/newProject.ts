// What a new project is made from, the same for a window (`renderer/store.ts`)
// and a phone (`main/phone/projects.ts`).

/** A new space's folder name from its name: lower case, a dash for each run of anything else. */
export const spaceFolderName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "space";

/**
 * Repo links in a request: a known host's (GitHub, GitLab, Bitbucket, Codeberg), one ending in
 * `.git`, or an scp-style `git@host:owner/repo`; any other web link is only words.
 */
const REPO_LINK = /\bhttps?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/[\w.-]+\/[\w.-]+|\b(?:https?|ssh|git):\/\/\S+?\.git\b|\b[\w.-]+@[\w.-]+:[\w.-]+\/[\w.-]+/g;

export const repoLinksIn = (text: string): string[] => [...new Set((text.match(REPO_LINK) ?? []).map((link) => link.replace(/[).,;:!?'"]+$/, "")))];

/** The folder a clone of [url] takes: the link's last part, without `.git`. */
export const nameFromLink = (url: string): string => {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "");
};
