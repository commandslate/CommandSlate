// New project, from the sidebar, the palette or the menu: what are we
// building? Every way in goes straight to one confirm screen with the name
// already filled in, editable there and any time after. Described in the
// composer, the quick model names it; a folder opened names it after the
// folder (a folder of repos stays where it is, its repos listed with
// switches); a repo link names it after the repo (or its owner, for a
// generic name like "web") and clones at once, in its row; Start blank is
// "Untitled project". A folder dropped or a link pasted anywhere still works.
import { ArrowLeft, FolderOpen, Link, Plus, Sparkles, X } from "lucide-react";
import { useState } from "react";

import { l10n } from "../l10n.ts";
import { LinkField } from "../onboarding/_components/LinkField.tsx";
import { ReposStep } from "../onboarding/_components/ReposStep.tsx";
import { useSpaceSetup } from "../onboarding/_lib/useSpaceSetup.ts";
import { IdeaBox } from "../projects/_components/IdeaBox.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Refusal } from "../ui/Text.tsx";
import { Spinner } from "./_components/Spinner.tsx";
import styles from "./NewSpaceDialog.module.scss";

const t = l10n.spaceSetup;

type Setup = ReturnType<typeof useSpaceSetup>;

/** The first screen: the question, the composer, then the three other ways in. */
function Start(props: { setup: Setup }) {
  const { setup } = props;
  const [linking, setLinking] = useState(false);
  const ways = [
    { action: "space-from-folders", icon: <FolderOpen size={17} />, title: t.openFolder, about: t.openFolderAbout, go: setup.chooseFolders },
    { action: "space-from-link", icon: <Link size={17} />, title: t.cloneRepo, about: t.cloneRepoAbout, go: () => setLinking(true) },
    { action: "space-empty", icon: <Plus size={17} />, title: t.startBlank, about: t.startBlankAbout, go: setup.blank },
  ];
  return (
    <div className={styles.pane} data-screen="start">
      <h1 className={styles.title}>{t.startTitle}</h1>
      <p className={styles.lede}>{t.startAbout}</p>
      <div className={styles.composer} data-composer>
        <IdeaBox folders={[]} newProject={{ onCompose: setup.fromIdea }} />
      </div>
      <div className={styles.or}>{t.or}</div>
      {linking ? (
        <LinkField onClone={setup.fromLink} onCancel={() => setLinking(false)} />
      ) : (
        <div className={styles.ways}>
          {ways.map((way) => (
            <button key={way.action} className={styles.way} data-action={way.action} disabled={setup.busy !== null} onClick={way.go}>
              <span className={styles.wayIcon}>{way.icon}</span>
              <span className={styles.wayText}>
                <b>{way.title}</b>
                <span>{way.about}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {setup.refused && <Refusal>{setup.refused}</Refusal>}
      <div className={styles.hint}>
        {t.dropAnywhere} <kbd>{setup.pasteKey}</kbd>
      </div>
    </div>
  );
}

/** The confirm screen: the name filled in and editable, where it lives, and its code (or, described, what it builds). */
function Confirm(props: { setup: Setup }) {
  const { setup } = props;
  const route = setup.route!;
  return (
    <div className={styles.pane} data-screen="confirm" data-route={route}>
      <div className={styles.ident}>
        <span key={setup.named.charAt(0).toUpperCase()} className={styles.tile} aria-hidden>
          {setup.named.charAt(0).toUpperCase()}
        </span>
        <div className={styles.nameField}>
          <div className={styles.nameRow}>
            <input
              className={styles.name}
              data-field="project-name"
              aria-label={t.nameLabel}
              placeholder={setup.fallback}
              value={setup.name}
              onChange={(e) => setup.setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setup.create()}
            />
            <span className={styles.tag}>{t.renameAnytime}</span>
          </div>
          {setup.where && (
            <div className={styles.where}>
              {route === "link" ? <Link size={12} /> : <FolderOpen size={12} />}
              <code>{setup.where}</code>
              {setup.stays && <span>· {t.staysWhere}</span>}
            </div>
          )}
        </div>
      </div>
      {route === "idea" && setup.idea ? (
        <div className={styles.brief}>
          <span className={styles.briefHead}>
            {t.ideaHeading}
            <span className={styles.briefLayout}>{t.layout[setup.idea.layout]}</span>
          </span>
          <p className={styles.briefText}>{setup.idea.brief}</p>
          {setup.refused && <Refusal>{setup.refused}</Refusal>}
        </div>
      ) : (
        <ReposStep
          name={setup.named}
          found={route === "folder"}
          repos={setup.draft.repos}
          clones={setup.clones}
          cloned={setup.cloned}
          busy={setup.busy}
          refused={setup.refused}
          onToggle={setup.toggle}
          onAll={setup.setAll}
          onAddFolder={setup.addFolder}
          onClone={setup.cloneAnother}
          onDismiss={setup.dismissClone}
        />
      )}
    </div>
  );
}

/** What the foot says beside its buttons. */
function footNote(setup: Setup): string {
  if (setup.cloning) return t.footCloning;
  if (setup.route === "idea") return t.footIdea;
  const total = setup.draft.repos.length;
  return total > 0 ? t.footCount(setup.chosen.length, total, setup.named) : t.footBlank;
}

export function NewSpaceDialog(props: { onClose: () => void; /** Once the project is open; closing by default. */ onOpened?: () => void }) {
  const setup = useSpaceSetup({ onOpened: props.onOpened ?? props.onClose });
  const { route } = setup;
  const head = (
    <div className={styles.top}>
      {route && (
        <IconButton title={t.back} data-action="space-back-arrow" disabled={setup.creating} onClick={setup.back}>
          <ArrowLeft size={16} />
        </IconButton>
      )}
      <span className={styles.crumbs}>
        {route ? (
          <>
            {t.dialogTitle}
            <span aria-hidden>/</span>
            <b>{t.route[route]}</b>
          </>
        ) : (
          <>
            <Sparkles size={13} />
            {t.dialogTitle}
          </>
        )}
      </span>
      <IconButton title={t.close} data-action="space-close" onClick={props.onClose}>
        <X size={16} />
      </IconButton>
    </div>
  );
  return (
    <Dialog wide className={styles.dialog} title={t.dialogTitle} head={head} onClose={props.onClose}>
      <div className={styles.body} data-over={setup.over || undefined} {...setup.dropTarget}>
        {route ? <Confirm key={route} setup={setup} /> : <Start setup={setup} />}
        {!route && setup.busy && (
          <div className={styles.toast} role="status">
            <Spinner size={13} />
            {setup.busy}
          </div>
        )}
      </div>
      {route && (
        <div className={styles.foot}>
          <span className={styles.note}>{footNote(setup)}</span>
          <Button variant="quiet" size="large" data-action="space-back" disabled={setup.creating} onClick={setup.back}>
            {t.back}
          </Button>
          <Button variant="primary" size="large" data-action="space-create" disabled={!setup.canCreate} onClick={setup.create}>
            {setup.creating ? t.creating : t.createNamed(setup.named)}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
