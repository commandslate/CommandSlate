// New project's confirm screen, its code: the repos found or cloned for it,
// each a row with a switch (all on to begin with), a clone under way as a
// row of its own, then Add folder and Clone another. A folder can also be
// dropped on the dialog, or a repo link pasted.
import { Check, FolderOpen, Folder, GitBranch, GitFork, Link, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";

import { samePath } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import type { SpaceRepo } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { Spinner } from "../../workspaces/_components/Spinner.tsx";
import type { PendingClone } from "../_lib/useSpaceSetup.ts";
import { LinkField } from "./LinkField.tsx";
import styles from "./ReposStep.module.scss";

const t = l10n.spaceSetup;

/** Each row comes in a beat after the one above it. */
const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

export function ReposStep(props: {
  /** The project's name, for where Add folder moves a folder. */
  name: string;
  /** "Found 3 repos" for a folder opened; a plainer heading otherwise. */
  found: boolean;
  repos: SpaceRepo[];
  clones: PendingClone[];
  /** Repos cloned here, which say so. */
  cloned: string[];
  /** What is under way: a move or a pick; null when nothing is. */
  busy: string | null;
  refused: string | null;
  onToggle: (path: string, chosen: boolean) => void;
  onAll: (chosen: boolean) => void;
  onAddFolder: () => void;
  onClone: (url: string) => void;
  onDismiss: (url: string) => void;
}) {
  const [linking, setLinking] = useState(false);
  const rows = props.repos.length + props.clones.length;
  const allOn = props.repos.length > 0 && props.repos.every((r) => r.chosen);
  return (
    <div className={styles.step}>
      {rows > 0 ? (
        <>
          <div className={styles.head}>
            <span>{props.found ? t.foundRepos(props.repos.length) : t.reposHeading}</span>
            {props.repos.length > 1 && (
              <button className={styles.all} data-action="space-all" onClick={() => props.onAll(!allOn)}>
                {allOn ? t.turnAllOff : t.turnAllOn}
              </button>
            )}
          </div>
          <div className={styles.list} data-space-repos>
            {props.repos.map((repo, i) => (
              <div
                key={repo.path}
                className={styles.row}
                style={stagger(i)}
                title={repo.path}
                data-repo={repo.name}
                data-off={!repo.chosen || undefined}
                onClick={() => props.onToggle(repo.path, !repo.chosen)}
              >
                <span className={styles.mark}>{props.cloned.some((p) => samePath(p, repo.path)) ? <GitFork size={15} /> : <Folder size={15} />}</span>
                <span className={styles.text}>
                  <span className={styles.name}>{repo.name}</span>
                  <span className={styles.sub}>
                    {repo.git ? (
                      <>
                        <GitBranch size={11} />
                        {t.gitRepo}
                      </>
                    ) : (
                      t.notGit
                    )}
                  </span>
                </span>
                <span className={styles.meta}>
                  {props.cloned.some((p) => samePath(p, repo.path)) && (
                    <span className={styles.done}>
                      <Check size={13} />
                      {t.cloned}
                    </span>
                  )}
                  {/* The row toggles too; the switch's own click is not counted twice. */}
                  <span onClick={(e) => e.stopPropagation()}>
                    <Switch on={repo.chosen} label={t.repoSwitch(repo.name)} onChange={(on) => props.onToggle(repo.path, on)} />
                  </span>
                </span>
              </div>
            ))}
            {props.clones.map((clone, i) => (
              <div key={clone.url} className={styles.row} style={stagger(props.repos.length + i)} title={clone.error ?? clone.url} data-cloning={clone.name} data-failed={clone.error ? true : undefined}>
                <span className={styles.mark}>
                  <GitFork size={15} />
                </span>
                <span className={styles.text}>
                  <span className={styles.name}>{clone.name}</span>
                  <span className={styles.sub}>{clone.url}</span>
                </span>
                <span className={styles.meta}>
                  {clone.error ? (
                    <>
                      <span className={styles.failed}>{t.cloneFailed}</span>
                      <IconButton title={t.dismiss} onClick={() => props.onDismiss(clone.url)}>
                        <X size={14} />
                      </IconButton>
                    </>
                  ) : (
                    <>
                      <span>{t.cloningRow}</span>
                      <span className={styles.progress} role="progressbar" aria-label={t.cloningRow}>
                        <i />
                      </span>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        !props.busy && <div className={styles.empty}>{t.noCode}</div>
      )}
      {props.busy && (
        <span className={styles.busy}>
          <Spinner size={14} />
          {props.busy}
        </span>
      )}
      {props.refused && <Refusal>{props.refused}</Refusal>}
      {linking ? (
        <LinkField onClone={(url) => (props.onClone(url), setLinking(false))} onCancel={() => setLinking(false)} />
      ) : (
        <div className={styles.adds}>
          <button className={styles.add} title={t.addFolderHint(props.name)} data-action="space-choose-folder" disabled={props.busy !== null} onClick={props.onAddFolder}>
            <FolderOpen size={14} />
            {t.addFolder}
          </button>
          <button className={styles.add} data-action="space-clone" disabled={props.busy !== null} onClick={() => setLinking(true)}>
            <Link size={14} />
            {t.cloneAnother}
          </button>
        </div>
      )}
    </div>
  );
}
