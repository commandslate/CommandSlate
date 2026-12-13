// Folders that make poor homes for repos: ones a cloud service syncs, and,
// on macOS, Documents, the Desktop and Downloads, which the system guards per app.

import { l10n } from "../l10n.ts";

const t = l10n.riskyFolder;

const tidy = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** OneDrive's own folder: "OneDrive", or "OneDrive - Contoso" for a work account. */
const isOneDrive = (name: string) => name === "onedrive" || name.startsWith("onedrive - ");

/** Why [path] is a poor place for repos on this machine, in one sentence, or null when it is fine. */
export function riskyFolderWarning(path: string, platform: string | undefined, home: string | undefined): string | null {
  if (!path.trim() || !home) return null;
  const full = tidy(path.trim().replace(/^~(?=\/|\\|$)/, () => home));
  // On Windows a synced folder is often moved off the home drive, so look along the whole path.
  if (platform === "win32") {
    const names = full.toLowerCase().split("/");
    if (names.some(isOneDrive)) return t.oneDrive;
    if (names.includes("dropbox")) return t.dropbox;
  }
  // Linux paths keep their case; folder names below home are matched without it everywhere.
  const folded = platform === "linux" ? (s: string) => s : (s: string) => s.toLowerCase();
  const base = folded(tidy(home));
  if (folded(full) !== base && !folded(full).startsWith(`${base}/`)) return null;
  const [first = "", second = "", third = ""] = full.slice(base.length + 1).toLowerCase().split("/");

  if (first === "library" && second === "mobile documents") return t.iCloud;
  if (first === "library" && second === "cloudstorage") return cloudNamed(third);
  if (isOneDrive(first)) return t.oneDrive;
  if (first === "dropbox") return t.dropbox;
  if (first === "google drive") return t.googleDrive;
  if (platform === "darwin" && first === "documents") return t.macDocuments;
  if (platform === "darwin" && first === "desktop") return t.macDesktop;
  if (platform === "darwin" && first === "downloads") return t.macDownloads;
  if (platform === "win32" && first === "documents") return t.windowsDocuments;
  if (platform === "win32" && first === "desktop") return t.windowsDesktop;
  return null;
}

/** A provider's folder under ~/Library/CloudStorage, named for it: "OneDrive-Personal", "GoogleDrive-me@x". */
function cloudNamed(folder: string): string {
  if (folder.startsWith("onedrive")) return t.oneDrive;
  if (folder.startsWith("dropbox")) return t.dropbox;
  if (folder.startsWith("googledrive")) return t.googleDrive;
  return t.cloud;
}
