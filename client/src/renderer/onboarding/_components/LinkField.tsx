// New project's inline Clone repo: a link pasted into one field, or one of
// the operator's own repos (from their signed-in gh and glab) picked from
// the chips under it. Enter clones; Escape puts the field away.
import { CornerDownLeft, GitFork, Link } from "lucide-react";
import { useMemo, useState } from "react";

import type { HostRepo, HostRepoSource } from "../../../engine/wire.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { hostRepos } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { isRepoLink } from "../../workspaces/_components/CloneDialog.tsx";
import styles from "./LinkField.module.scss";

/** How many of the operator's repos are offered: the latest pushed. */
const OFFERED = 6;

/** The link a repo is cloned by: the one its CLI's git_protocol names. */
const linkOf = (source: HostRepoSource, repo: HostRepo) => (source.preferSsh ? repo.sshUrl : repo.httpsUrl);

/** The operator's repos, latest first, as chips; nothing while they are read or when no CLI is signed in. */
function YourRepos(props: { onPick: (url: string) => void }) {
  const sources = useRead("hostRepos", hostRepos);
  const offered = useMemo(
    () =>
      (sources ?? [])
        .flatMap((source) => source.repos.map((repo) => ({ repo, url: linkOf(source, repo) })))
        .sort((a, b) => (b.repo.updatedAt ?? "").localeCompare(a.repo.updatedAt ?? ""))
        .slice(0, OFFERED),
    [sources],
  );
  if (offered.length === 0) return null;
  return (
    <div className={styles.yours}>
      <span className={styles.yoursLabel}>{l10n.spaceSetup.yours}</span>
      {offered.map(({ repo, url }) => (
        <button key={url} className={styles.chip} data-action="pick-host-repo" data-repo={repo.fullName} title={repo.description ?? url} onClick={() => props.onPick(url)}>
          <GitFork size={12} />
          {repo.fullName}
        </button>
      ))}
    </div>
  );
}

export function LinkField(props: { onClone: (url: string) => void; onCancel: () => void }) {
  const t = l10n.spaceSetup;
  const [link, setLink] = useState("");
  const ok = isRepoLink(link);
  return (
    <div className={styles.field}>
      <div className={styles.row}>
        <Link size={16} className={styles.icon} />
        <input
          autoFocus
          className={styles.input}
          data-field="clone-link"
          aria-label={t.linkPlaceholder}
          placeholder={t.linkPlaceholder}
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && ok) props.onClone(link.trim());
            // Escape puts the field away, and leaves the dialog open.
            if (e.key === "Escape") (e.stopPropagation(), props.onCancel());
          }}
        />
        <Button variant="quiet" onClick={props.onCancel}>
          {t.linkCancel}
        </Button>
        <Button variant="primary" data-action="clone-link" disabled={!ok} onClick={() => props.onClone(link.trim())}>
          {t.linkClone}
          <CornerDownLeft size={12} />
        </Button>
      </div>
      <YourRepos onPick={props.onClone} />
    </div>
  );
}
