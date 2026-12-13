import { FolderPlus } from "lucide-react";
import { useEffect, useState } from "react";

import type { RepoRequest as Asked } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Select } from "../../ui/Select.tsx";
import styles from "./RepoRequest.module.scss";

/**
 * The operator's answer to a repo request: no, or yes to one of the repos it
 * offers. For a project to make, yes with whether it goes on the thread too.
 */
export type RepoAnswer = { accept: boolean; repo?: string; alwaysAllow?: boolean; addToThread?: boolean };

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
 * The project the agent asked to have made with `create_project`: its name
 * and why, where it is made, and whether it goes on the thread too, which
 * starts on what the agent asked. One per request: a new one is a new card.
 */
function ProjectRequest(props: { asked: Asked; onAnswer: (requestId: string, answer: RepoAnswer) => Promise<void> }) {
  const { asked } = props;
  const [add, setAdd] = useState(asked.addToThread !== false);
  const [busy, setBusy] = useState(false);
  const name = asked.repo;
  const reason = asked.reason.trim();
  const answer = (given: RepoAnswer) => {
    setBusy(true);
    void props.onAnswer(asked.requestId, given).finally(() => setBusy(false));
  };

  return (
    <div className={styles.band}>
      <section className={styles.card} data-repo-request={asked.requestId} data-new-project={name} aria-label={l10n.projectRequestTitle}>
        <header className={styles.head}>
          <FolderPlus size={15} className={styles.icon} />
          <span className={styles.title}>{l10n.projectRequestTitle}</span>
        </header>
        <p className={styles.words}>{reason ? l10n.projectRequestMessage(name, reason) : l10n.projectRequestMessageNoReason(name)}</p>
        <p className={styles.note}>{asked.mod ? l10n.projectRequestWhereMod : l10n.projectRequestWhere}</p>
        {asked.path && (
          <p className={styles.path} title={asked.path}>
            {asked.path}
          </p>
        )}
        {asked.exists && <p className={styles.note}>{l10n.projectRequestExists(name)}</p>}
        <Checkbox checked={add} onChange={setAdd} data-action="project-add-to-thread">
          {l10n.projectRequestAddToThread}
        </Checkbox>
        <footer className={styles.answers}>
          <Button variant="quiet" disabled={busy} data-action="repo-no" onClick={() => answer({ accept: false })}>
            {l10n.repoRequestNo}
          </Button>
          <Button variant="primary" disabled={busy} data-action="project-create" onClick={() => answer({ accept: true, addToThread: add })}>
            {l10n.projectRequestCreate}
          </Button>
        </footer>
      </section>
    </div>
  );
}
