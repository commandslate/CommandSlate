import { FolderPlus } from "lucide-react";
import { useEffect, useState } from "react";

import type { RepoRequest as Asked } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { leaf, parent } from "../../lib/paths.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Select } from "../../ui/Select.tsx";
import styles from "./RepoRequest.module.scss";

/**
 * The operator's answer to a repo request: no, or yes to one of the repos it
 * offers. For a project to make, yes with whether it goes on the thread too,
 * and the name the operator gave it when not the agent's.
 */
export type RepoAnswer = { accept: boolean; repo?: string; alwaysAllow?: boolean; addToThread?: boolean; name?: string };

/**
 * The repo the agent asked for with `add_repo_to_thread`: which one and
 * why, another to add instead, and whether to ask again on this thread.
 * A `create_project` gets its own card.
 */
export function RepoRequest(props: { asked?: Asked; onAnswer: (requestId: string, answer: RepoAnswer) => Promise<void> }) {
  const asked = props.asked;
  const [repo, setRepo] = useState("");
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);

  // A new request starts on the repo it proposes.
  useEffect(() => {
    setRepo(asked?.repo ?? "");
    setAlways(false);
    setBusy(false);
  }, [asked?.requestId]);

  if (!asked) return null;
  if (asked.newProject) return <ProjectRequest key={asked.requestId} asked={asked} onAnswer={props.onAnswer} />;

  // The proposal first, then every other repo the thread could take.
  const offered = [{ path: asked.repo, linked: asked.linked }, ...asked.candidates.filter((c) => c.path !== asked.repo)];
  const picked = offered.find((c) => c.path === repo) ?? offered[0];
  const name = leaf(asked.repo);
  const answer = (given: RepoAnswer) => {
    setBusy(true);
    void props.onAnswer(asked.requestId, given).finally(() => setBusy(false));
  };

  return (
    <div className={styles.band}>
      <section className={styles.card} data-repo-request={asked.requestId} aria-label={l10n.repoRequestTitle}>
        <header className={styles.head}>
          <FolderPlus size={15} className={styles.icon} />
          <span className={styles.title}>{l10n.repoRequestTitle}</span>
        </header>
        <p className={styles.words}>{asked.reason ? l10n.repoRequestMessage(name, asked.reason) : l10n.repoRequestMessageNoReason(name)}</p>
        {!picked.linked && <p className={styles.note}>{l10n.repoRequestUnlinked(leaf(picked.path))}</p>}
        {offered.length > 1 && (
          <div className={styles.pick}>
            <span className={styles.pickLabel}>{l10n.repoRequestAddLabel}</span>
            <Select
              label={l10n.repoRequestPickAnother}
              value={picked.path}
              disabled={busy}
              options={offered.map((c) => ({ value: c.path, label: c.linked ? leaf(c.path) : l10n.repoRequestNotLinkedTag(leaf(c.path)) }))}
              onChange={setRepo}
            />
          </div>
        )}
        <div title={l10n.repoRequestAlwaysAllowHint}>
          <Checkbox checked={always} onChange={setAlways} data-action="repo-always">
            {l10n.repoRequestAlwaysAllow}
          </Checkbox>
        </div>
        <footer className={styles.answers}>
          <Button variant="quiet" disabled={busy} data-action="repo-no" onClick={() => answer({ accept: false })}>
            {l10n.repoRequestNo}
          </Button>
          <Button variant="primary" disabled={busy} data-action="repo-add" onClick={() => answer({ accept: true, repo: picked.path, alwaysAllow: always || undefined })}>
            {l10n.repoRequestAdd}
          </Button>
        </footer>
      </section>
    </div>
  );
}

/**
 * The project the agent asked to have made with `create_project`, which an
 * agent never makes on its own: the Create project dialog opens on it, its
 * name filled in from the agent's, to confirm, rename or not create. The
 * card stays under it, so a dialog closed is opened again. One per request:
 * a new one is a new card.
 */
function ProjectRequest(props: { asked: Asked; onAnswer: (requestId: string, answer: RepoAnswer) => Promise<void> }) {
  const { asked } = props;
  const [add, setAdd] = useState(asked.addToThread !== false);
  const [name, setName] = useState(asked.repo);
  const [naming, setNaming] = useState(true);
  const [busy, setBusy] = useState(false);
  const proposed = asked.repo;
  const typed = name.trim();
  const reason = asked.reason.trim();
  const message = reason ? l10n.projectRequestMessage(proposed, reason) : l10n.projectRequestMessageNoReason(proposed);
  // Where it is made, under the name as typed.
  const above = asked.path ? parent(asked.path) : null;
  const where = above && typed ? `${above.replace(/[\\/]+$/, "")}/${typed}` : null;
  const answer = (given: RepoAnswer) => {
    setBusy(true);
    void props.onAnswer(asked.requestId, given).finally(() => setBusy(false));
  };
  const create = () => {
    if (typed && !busy) answer({ accept: true, addToThread: add, ...(typed !== proposed && { name: typed }) });
  };

  return (
    <div className={styles.band}>
      <section className={styles.card} data-repo-request={asked.requestId} data-new-project={proposed} aria-label={l10n.projectRequestTitle}>
        <header className={styles.head}>
          <FolderPlus size={15} className={styles.icon} />
          <span className={styles.title}>{l10n.projectRequestTitle}</span>
        </header>
        <p className={styles.words}>{message}</p>
        <footer className={styles.answers}>
          <Button variant="quiet" disabled={busy} data-action="repo-no" onClick={() => answer({ accept: false })}>
            {l10n.repoRequestNo}
          </Button>
          <Button variant="primary" disabled={busy} data-action="project-review" onClick={() => setNaming(true)}>
            {l10n.projectRequestReview}
          </Button>
        </footer>
      </section>
      {naming && (
        <Dialog title={l10n.projectless.createTitle} onClose={() => setNaming(false)}>
          <div className={styles.dialogBody} data-project-request={asked.requestId}>
            <span className={styles.dialogNote}>{message}</span>
            <input
              autoFocus
              className={styles.projectName}
              data-field="project-name"
              aria-label={l10n.projectless.createNameLabel}
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") create();
              }}
            />
            <span className={styles.dialogNote}>{asked.mod ? l10n.projectRequestWhereMod : l10n.projectRequestWhere}</span>
            {where && (
              <span className={styles.dialogPath} title={where}>
                {l10n.projectRequestBecomes(where)}
              </span>
            )}
            {asked.exists && typed === proposed && <span className={styles.dialogNote}>{l10n.projectRequestExists(proposed)}</span>}
            <Checkbox checked={add} onChange={setAdd} data-action="project-add-to-thread">
              {l10n.projectRequestAddToThread}
            </Checkbox>
          </div>
          <DialogActions>
            <Button disabled={busy} data-action="project-decline" onClick={() => answer({ accept: false })}>
              {l10n.projectRequestDecline}
            </Button>
            <Button variant="primary" disabled={busy || !typed} data-action="project-create" onClick={create}>
              {l10n.projectless.createConfirm}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
}
