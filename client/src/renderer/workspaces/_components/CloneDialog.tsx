// "Clone a repo": a repo lands as a folder in the workspace's root, cloned by
// the machine's own git. The link can be pasted or picked from the repos the
// operator's signed-in gh and glab can see. The repo list and the branch list
// are optional and never block the clone: a link alone clones the default
// branch. The dialog never lists the folder on the workspace; its caller does.
import { Lock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { HostRepo, HostRepoSource } from "../../../engine/wire.ts";
import { leaf } from "../../lib/paths.ts";
import { since } from "../../lib/time.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { cloneRepo, hostRepos, remoteBranches, type FolderPlace } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./CloneDialog.module.scss";

/** How long the link must sit still before its branches are read: one ls-remote per pause, not per keystroke. */
const BRANCH_PAUSE_MS = 500;

/** The repo's name from its link: the last segment without `.git`. */
export const nameFromLink = (url: string): string => {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "");
};

/**
 * Whether pasted or dropped text is a repo link the engine would clone: one
 * of git's transports, or scp-style `user@host:owner/repo`. The engine checks
 * again; this only decides whether the clone dialog opens.
 */
export const isRepoLink = (text: string): boolean => {
  const link = text.trim();
  return /^(https?|ssh|git):\/\/[^\s/]+\/\S+$/i.test(link) || /^[\w.-]+@[\w.-]+:[^\s/]\S*$/.test(link);
};

/** The link a repo is cloned by: the one its CLI's git_protocol names. */
const linkOf = (source: HostRepoSource, repo: HostRepo) => (source.preferSsh ? repo.sshUrl : repo.httpsUrl);

function YourRepos(props: { picked: string; onPick: (url: string, name: string) => void }) {
  const sources = useRead("hostRepos", hostRepos);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const rows = useMemo(
    () =>
      (sources ?? []).flatMap((source) =>
        source.repos
          .filter((repo) => !query || repo.fullName.toLowerCase().includes(query) || repo.description?.toLowerCase().includes(query))
          .map((repo) => ({ source, repo })),
      ),
    [sources, query],
  );
  if (sources === undefined) return <Note>{l10n.cloneReadingRepos}</Note>;
  if (!sources || sources.length === 0) return <Note>{l10n.cloneSignInHint}</Note>;
  const listed = sources.some((s) => s.repos.length > 0);
  return (
    <div className={styles.repos}>
      {sources.filter((s) => s.error).map((s) => (
        <Note key={s.cli}>{l10n.cloneSourceError(s.cli, s.error!)}</Note>
      ))}
      {listed && <Field data-field="filter-repos" placeholder={l10n.cloneFilterRepos} value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className={styles.list} role="listbox" aria-label={l10n.cloneYourRepos}>
        {rows.map(({ source, repo }) => {
          const url = linkOf(source, repo);
          const when = repo.updatedAt ? since(Date.parse(repo.updatedAt)) : null;
          return (
            <button
              key={`${source.host} ${repo.fullName}`}
              className={styles.repo}
              role="option"
              aria-selected={props.picked === url}
              data-repo={repo.fullName}
              onClick={() => props.onPick(url, repo.fullName.split("/").pop() ?? repo.fullName)}
            >
              <span className={styles.repoHead}>
                <span className={styles.repoName}>{repo.fullName}</span>
                {repo.private && (
                  <span className={styles.tag}>
                    <Lock size={10} />
                    {l10n.clonePrivate}
                  </span>
                )}
                {when && <span className={styles.when}>{l10n.ago(when.unit, when.count)}</span>}
              </span>
              {repo.description && <span className={styles.description}>{repo.description}</span>}
            </button>
          );
        })}
        {listed && rows.length === 0 && <Note>{l10n.cloneNoMatch}</Note>}
        {!listed && !sources.some((s) => s.error) && <Note>{l10n.cloneNoRepos}</Note>}
      </div>
    </div>
  );
}

/** The link's branches once it has sat still; null when they could not be read. */
function useBranches(url: string): { branches: string[]; defaultBranch?: string | null } | null | undefined {
  const [settled, setSettled] = useState(url);
  useEffect(() => {
    const t = setTimeout(() => setSettled(url), BRANCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [url]);
  const read = useRead(`branches ${settled}`, async () => {
    if (!settled.trim()) return null;
    const answer = await remoteBranches(settled.trim());
    return answer.error ? null : answer;
  });
  return settled === url ? read : undefined;
}

export function CloneDialog(props: {
  place: FolderPlace;
  /** The folder it lands in, for the note that says so. */
  root: string;
  /** A link pasted or dropped before the dialog opened. */
  initialUrl?: string;
  onCloned: (path: string) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(props.initialUrl ?? "");
  // The folder name follows the link until the operator types one.
  const [ownName, setOwnName] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const [shallow, setShallow] = useState(false);
  const [submodules, setSubmodules] = useState(false);
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const name = ownName ?? nameFromLink(url);
  const branches = useBranches(url);

  const pick = (link: string, repoName: string) => {
    setUrl(link);
    setOwnName(repoName === nameFromLink(link) ? null : repoName);
    setBranch("");
  };
  const clone = () =>
    url.trim() &&
    !busy &&
    attempt(async () => {
      const path = await cloneRepo(props.place, url.trim(), { name: name.trim() || undefined, branch: branch || undefined, shallow, submodules });
      props.onCloned(path);
    });

  const defaultLabel = branches?.defaultBranch ? l10n.cloneBranchDefault(branches.defaultBranch) : l10n.cloneBranchDefaultUnknown;
  const options = [{ value: "", label: defaultLabel }, ...(branches?.branches ?? []).filter((b) => b !== branches?.defaultBranch).map((b) => ({ value: b, label: b }))];

  return (
    <Dialog title={l10n.cloneTitle} wide onClose={props.onClose}>
      <DialogBody>{l10n.cloneIntro}</DialogBody>
      <label className={styles.field}>
        <span className={styles.label}>{l10n.cloneUrl}</span>
        <Field
          autoFocus
          data-field="clone-link"
          placeholder={l10n.wsCloneLink}
          value={url}
          onChange={(e) => (setUrl(e.target.value), setBranch(""))}
          onKeyDown={(e) => e.key === "Enter" && clone()}
        />
      </label>
      <div className={styles.field}>
        <span className={styles.label}>{l10n.cloneYourRepos}</span>
        <YourRepos picked={url} onPick={pick} />
      </div>
      <div className={styles.row}>
        <label className={styles.field}>
          <span className={styles.label}>{l10n.cloneName}</span>
          <Field data-field="clone-name" value={name} onChange={(e) => setOwnName(e.target.value)} />
        </label>
        <div className={styles.field}>
          <span className={styles.label}>{l10n.cloneBranch}</span>
          <Select label={l10n.cloneBranch} value={branch} options={options} onChange={setBranch} disabled={!branches} />
        </div>
      </div>
      {url.trim() && branches === undefined && <Note>{l10n.cloneReadingBranches}</Note>}
      {url.trim() && branches === null && <Note>{l10n.cloneBranchesUnavailable}</Note>}
      {name.trim() && <Note>{l10n.cloneInto(`${leaf(props.root)}/${name.trim()}`)}</Note>}
      <div className={styles.options}>
        <Checkbox checked={shallow} onChange={setShallow} data-action="clone-shallow">
          {l10n.cloneShallow}
        </Checkbox>
        <Checkbox checked={submodules} onChange={setSubmodules} data-action="clone-submodules">
          {l10n.cloneSubmodules}
        </Checkbox>
      </div>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" data-action="clone" disabled={!url.trim() || busy} onClick={clone}>
          {busy ? l10n.cloneCloning : l10n.cloneAction}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
