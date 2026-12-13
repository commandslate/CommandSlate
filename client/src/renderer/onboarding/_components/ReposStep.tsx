// A new space's second step: its repos. Those already in its folder are
// listed to tick; more come from a folder anywhere (moved in), a clone, a
// folder dropped on the step or a repo link pasted.
import { Download, FolderInput, GitBranch, Plus } from "lucide-react";

import { l10n } from "../../l10n.ts";
import type { SpaceRepo } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { FileTypeMark } from "../../ui/FileTypeMark.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { Spinner } from "../../workspaces/_components/Spinner.tsx";
import styles from "./ReposStep.module.scss";

export function ReposStep(props: {
  name: string;
  repos: SpaceRepo[];
  /** What is under way: a read, a move or a pick; null when nothing is. */
  busy: string | null;
  refused: string | null;
  /** A folder is being dragged over the step. */
  over: boolean;
  /** The paste shortcut, as this computer writes it. */
  pasteKey: string;
  onToggle: (path: string, chosen: boolean) => void;
  onChoose: () => void;
  onClone: () => void;
}) {
  const chosen = props.repos.filter((r) => r.chosen).length;
  return (
    <div className={styles.step}>
      <div className={styles.heading}>
        <Eyebrow>{l10n.spaceSetup.reposHeading}</Eyebrow>
        {props.repos.length > 0 && <span className={styles.count}>{chosen}</span>}
      </div>
      <div className={styles.list} data-space-repos>
        {props.repos.length === 0 && !props.busy && <Note>{l10n.spaceSetup.reposNone}</Note>}
        {props.repos.map((repo) => (
          <div key={repo.path} className={styles.row} title={repo.path} data-repo={repo.name}>
            <Checkbox checked={repo.chosen} onChange={(on) => props.onToggle(repo.path, on)}>
              <span className={styles.repo}>
                <FileTypeMark name={repo.name} folder size={16} />
                <span className={styles.name}>{repo.name}</span>
              </span>
            </Checkbox>
            {repo.git ? (
              <span className={styles.tag}>
                <GitBranch size={11} />
                {l10n.linkGit}
              </span>
            ) : (
              repo.chosen && <span className={styles.tag}>{l10n.spaceSetup.notGit}</span>
            )}
          </div>
        ))}
        {props.busy && (
          <span className={styles.busy}>
            <Spinner size={14} />
            {props.busy}
          </span>
        )}
      </div>
      {props.refused && <Refusal>{props.refused}</Refusal>}

      <div className={styles.actions}>
        <Button variant="subtle" title={l10n.spaceSetup.chooseFolderHint(props.name)} data-action="space-choose-folder" disabled={props.busy !== null} onClick={props.onChoose}>
          <FolderInput size={14} />
          {l10n.spaceSetup.chooseFolder}
        </Button>
        <Button variant="subtle" data-action="space-clone" disabled={props.busy !== null} onClick={props.onClone}>
          <Download size={14} />
          {l10n.spaceSetup.cloneLink}
        </Button>
      </div>
      <div className={cx(styles.drop, props.over && styles.over)}>
        <Plus size={14} />
        {props.over ? l10n.spaceSetup.dropToAdd : l10n.spaceSetup.dropHint(props.pasteKey)}
      </div>
    </div>
  );
}
