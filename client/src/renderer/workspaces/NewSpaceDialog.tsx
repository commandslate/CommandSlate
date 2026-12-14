// New project, from the sidebar, the palette or the menu, as a wizard whose
// every way in asks its name just before it is made, so its folder takes it:
// what to build in a composer, then the name (suggested, or typed), which
// starts it on a coordinator thread (`startNewProject`); folders already on
// this computer (a repo, or a folder of repos) picked first, then the name,
// offered from the first folder, then its repos; a repo cloned from a link,
// after the name; or nothing yet, then the name.
// Opening it lands on its board.
import { Download, FolderOpen } from "lucide-react";
import { useState } from "react";

import { l10n } from "../l10n.ts";
import { ReposStep } from "../onboarding/_components/ReposStep.tsx";
import { useSpaceSetup } from "../onboarding/_lib/useSpaceSetup.ts";
import { IdeaBox } from "../projects/_components/IdeaBox.tsx";
import type { Tuning } from "../providers/providers.ts";
import { projectNameFromFolder, type RepoLayout, startNewProject } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Refusal } from "../ui/Text.tsx";
import { CloneDialog } from "./_components/CloneDialog.tsx";
import { ProjectNameStep } from "./_components/ProjectNameStep.tsx";
import styles from "./NewSpaceDialog.module.scss";

const t = l10n.spaceSetup;

/** What the name step goes on to: start what the composer asked, gather the folders picked, clone a repo, or open it empty. */
type Naming = ({ kind: "compose"; brief: string } & { tuning: Tuning | null; layout: RepoLayout }) | { kind: "folders"; paths: string[] } | { kind: "clone" } | { kind: "empty" };

export function NewSpaceDialog(props: { onClose: () => void; /** Once the space is open; closing by default. */ onOpened?: () => void }) {
  const opened = props.onOpened ?? props.onClose;
  const setup = useSpaceSetup({ onOpened: opened });
  const { named } = setup;
  const repos = setup.step === 2;
  // The wizard's name step, and what it goes on to.
  const [naming, setNaming] = useState<Naming | null>(null);
  const [creating, setCreating] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const nameFor = (next: Naming, name = "") => (setup.setName(name), setRefused(null), setNaming(next));
  // Folders first, so the name step can offer the first one's name.
  const chooseFolders = () =>
    void setup.chooseFolders().then((paths) => paths[0] && nameFor({ kind: "folders", paths }, projectNameFromFolder(paths[0])));
  const create = () => {
    if (!naming || creating || !setup.name.trim()) return;
    if (naming.kind === "folders") return void (setNaming(null), setup.startFromFolders(naming.paths));
    if (naming.kind === "clone") return void (setNaming(null), setup.startFromLink());
    if (naming.kind === "empty") return void setup.open(true);
    setCreating(true);
    setRefused(null);
    startNewProject({ tuning: naming.tuning, layout: naming.layout, name: setup.name }).then(opened, (e: Error) => (setRefused(e.message), setCreating(false)));
  };
  const busy = creating || setup.opening;
  return (
    <Dialog wide title={repos ? t.reposTitle(named) : t.dialogTitle} onClose={props.onClose}>
      {setup.cloning && <CloneDialog place={{ root: setup.cloning.root }} root={setup.cloning.root} initialUrl={setup.cloning.url} onCloned={setup.cloned} onClose={setup.closeClone} />}
      <div className={styles.body} data-over={setup.over || undefined} {...setup.dropTarget}>
        {naming ? (
          <ProjectNameStep
            brief={naming.kind === "compose" ? naming.brief : ""}
            provider={naming.kind === "compose" ? naming.tuning?.provider : undefined}
            name={setup.name}
            refused={refused ?? setup.refused}
            onName={setup.setName}
            onCreate={create}
          />
        ) : repos ? (
          <ReposStep
            name={named}
            repos={setup.draft.repos}
            busy={setup.busy}
            refused={setup.refused}
            over={setup.over}
            pasteKey={setup.pasteKey}
            onToggle={setup.toggle}
            onChoose={setup.chooseFolder}
            onClone={() => setup.clone()}
          />
        ) : (
          <div className={styles.compose}>
            <div className={styles.ask}>
              <span className={styles.question}>{t.composerLabel}</span>
              <span className={styles.about}>{t.composerAbout}</span>
            </div>
            <div data-composer>
              <IdeaBox folders={[]} newProject={{ onCompose: (start) => nameFor({ kind: "compose", ...start }) }} />
            </div>
            <div className={styles.folders}>
              <span className={styles.foldersAsk}>{t.fromFolders}</span>
              <Button variant="subtle" title={t.chooseFoldersHint} data-action="space-from-folders" disabled={setup.busy !== null} onClick={chooseFolders}>
                <FolderOpen size={14} />
                {t.chooseFolders}
              </Button>
              <Button variant="subtle" data-action="space-from-link" disabled={setup.busy !== null} onClick={() => nameFor({ kind: "clone" })}>
                <Download size={14} />
                {t.cloneLink}
              </Button>
              <span className={styles.drop}>{t.dropFolders}</span>
              <Button variant="quiet" className={styles.empty} data-action="space-empty" onClick={() => nameFor({ kind: "empty" })}>
                {t.startEmpty}
              </Button>
            </div>
            {setup.refused && <Refusal>{setup.refused}</Refusal>}
          </div>
        )}
      </div>
      {naming && (
        <div className={styles.foot}>
          <span className={styles.note} />
          <Button data-action="space-back" disabled={busy} onClick={() => (setNaming(null), setRefused(null))}>
            {t.back}
          </Button>
          <Button variant="primary" data-action="space-create" disabled={busy || !setup.name.trim()} onClick={create}>
            {naming.kind === "folders" || naming.kind === "clone" ? t.next : busy ? t.creating : t.create}
          </Button>
        </div>
      )}
      {repos && !naming && (
        <div className={styles.foot}>
          <span className={styles.note}>{t.repoCount(setup.chosen.length)}</span>
          <Button data-action="space-back" disabled={setup.opening} onClick={() => setup.setStep(1)}>
            {t.back}
          </Button>
          <Button variant="primary" data-action="space-open" disabled={setup.busy !== null || setup.opening || setup.chosen.length === 0} onClick={() => setup.open()}>
            {setup.opening ? t.opening : t.open(named)}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
