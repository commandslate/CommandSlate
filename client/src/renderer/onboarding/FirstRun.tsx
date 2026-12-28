// The board's middle on the first run, before there is a space: the window
// is already laid out as it will be, with New project open over it. Closing
// that says a default space will be made, and makes it on yes; the page
// behind says the same, so either way in is plain.
import { ArrowRight, FolderPlus, GitBranch, Layers, Sparkles, Users } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../l10n.ts";
import { spaceFolderName } from "../../shared/newProject.ts";
import { createProject, tildePath, workspacesRoot } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../ui/Dialog.tsx";
import { Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";
import { NewProjectDialog } from "../workspaces/NewProject.tsx";
import mark from "./commandslate-mark.png";
import styles from "./FirstRun.module.scss";

const t = l10n.firstRun;

/** What is open over the page: setup, the default space's question, or nothing. */
type Asking = "setup" | "default" | null;

/** Where the default space's folder will be, as the page and the question say it. */
function useDefaultWhere(name: string): string {
  const [where, setWhere] = useState<string>(t.inSpacesFolder);
  useEffect(() => {
    const folder = spaceFolderName(name);
    workspacesRoot(false).then(
      ({ root, folders }) => {
        // A folder of that name already there gets a number, so say the spaces folder rather than a path that is not it.
        const taken = folders.some((f) => f.name.toLowerCase() === folder);
        const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
        setWhere(t.inFolder(tildePath(taken ? root : root.replace(/[\\/]+$/, "") + sep + folder)));
      },
      () => undefined,
    );
  }, [name]);
  return where;
}

export function FirstRun(props: { initial?: Asking }) {
  const [asking, setAsking] = useState<Asking>(props.initial === undefined ? "setup" : props.initial);
  const name = t.defaultName;
  const where = useDefaultWhere(name);

  return (
    <div className={styles.page} data-view="first-run">
      <div className={styles.column}>
        <img className={styles.mark} src={mark} alt="" width={56} height={56} />
        <div className={styles.eyebrow}>{t.eyebrow}</div>
        <h1 className={styles.title}>{t.title}</h1>
        <p className={styles.subtitle}>{t.subtitle}</p>

        <div className={styles.choices}>
          <button type="button" className={styles.choice} data-action="first-run-setup" onClick={() => setAsking("setup")}>
            <span className={styles.icon} aria-hidden>
              <FolderPlus size={18} strokeWidth={1.75} />
            </span>
            <span className={styles.choiceName}>{t.setUp}</span>
            <span className={styles.choiceAbout}>{t.setUpAbout}</span>
            <span className={styles.go} aria-hidden>
              <ArrowRight size={14} strokeWidth={2} />
            </span>
          </button>
          <button type="button" className={styles.choice} data-action="first-run-skip" onClick={() => setAsking("default")}>
            <span className={styles.icon} aria-hidden>
              <Sparkles size={18} strokeWidth={1.75} />
            </span>
            <span className={styles.choiceName}>{t.skip}</span>
            <span className={styles.choiceAbout}>{t.skipAbout(name, where)}</span>
            <span className={styles.go} aria-hidden>
              <ArrowRight size={14} strokeWidth={2} />
            </span>
          </button>
        </div>

        <ul className={styles.glance}>
          <li>
            <GitBranch size={15} strokeWidth={1.75} aria-hidden />
            <span>
              <b>{t.threads}</b> {t.threadsAbout}
            </span>
          </li>
          <li>
            <Users size={15} strokeWidth={1.75} aria-hidden />
            <span>
              <b>{t.team}</b> {t.teamAbout}
            </span>
          </li>
          <li>
            <Layers size={15} strokeWidth={1.75} aria-hidden />
            <span>
              <b>{t.more}</b> {t.moreAbout}
            </span>
          </li>
        </ul>
      </div>

      {/* Opening a space swaps this page for its board, so nothing here needs closing then. */}
      {asking === "setup" && <NewProjectDialog onClose={() => setAsking("default")} onMade={() => undefined} />}
      {asking === "default" && <DefaultSpaceQuestion name={name} where={where} onBack={() => setAsking("setup")} onClose={() => setAsking(null)} />}
    </div>
  );
}

/** Setup closed: says the default space will be made, where, and that it can be changed; makes it on yes. */
function DefaultSpaceQuestion(props: { name: string; where: string; onBack: () => void; onClose: () => void }) {
  const { refused, busy, attempt } = useAttempt(() => undefined);
  return (
    <Dialog title={t.madeTitle} onClose={props.onClose}>
      <DialogBody>{t.madeBody(props.name, props.where)}</DialogBody>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button data-action="first-run-back" disabled={busy} onClick={props.onBack}>
          {t.backToSetup}
        </Button>
        <Button variant="primary" autoFocus data-action="first-run-make" disabled={busy} onClick={() => attempt(() => createProject(props.name))}>
          {t.make(props.name)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
