// Source Control, a surface of the deck: the thread's repos, its deploys,
// then the picked repo. Its CI checks are a surface of their own (checks/).
// Reads are `gitRead`, `threadGit` and `deployStatus` answers; every write is one the engine
// runs (`gitWrite`, `ship`, the deploy requests), never git or a CLI from
// this window.
import { Ellipsis, FileDiff, GitFork } from "lucide-react";
import { useMemo, useState } from "react";

import { leaf } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { deckCheckouts, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { Note } from "../ui/Text.tsx";
import { Deploy } from "./_components/Deploy.tsx";
import { showsDeploy } from "./deploy.ts";
import { DiffDialog } from "./_components/DiffDialog.tsx";
import { Section } from "./_components/Section.tsx";
import { WorktreesDialog } from "./_components/WorktreesDialog.tsx";
import { Repo } from "./Repo.tsx";
import styles from "./SourceControl.module.scss";

export function SourceControl() {
  // The open thread's, on the Projects hub the clicked project's main checkout, or beside a teammate the worktrees it edits in.
  const all = useStore(deckCheckouts);
  const team = useStore((s) => s.view === "team");
  const checkouts = useMemo(() => (team ? all.filter((c) => c.worktree) : all), [all, team]);
  const [picked, setPicked] = useState<string | null>(null);
  const [worktrees, setWorktrees] = useState(false);
  const [review, setReview] = useState(false);
  const usable = checkouts.filter((c) => !c.error);
  const current = usable.find((c) => c.folder === picked) ?? usable[0];
  // Hidden until Cloudflare or Vercel is switched on in Settings > Plugins.
  const deploy = useStore(showsDeploy);
  // The foot of the panel, under the scroll: the picked repo docks its graph there.
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const thread = useStore((s) => s.view === "thread");

  if (thread && checkouts.length === 0)
    return (
      <EmptyState icon={GitFork} headline={l10n.noRepos} data-empty="git">
        {l10n.noReposBody}
      </EmptyState>
    );
  return (
    <div className={styles.panel}>
    <div className={styles.scroll}>
      <div className={styles.review}>
        <Button className={styles.reviewButton} disabled={!current} data-action="review-all" onClick={() => setReview(true)}>
          <FileDiff size={14} />
          {l10n.scReviewAll}
        </Button>
      </div>
      <Section label={l10n.repositories} count={checkouts.length}>
        {checkouts.length === 0 && <Note>{l10n.noRepos}</Note>}
        {checkouts.map((checkout) => (
          <div key={checkout.folder} className={styles.repo} aria-current={checkout.folder === current?.folder}>
            <button className={styles.pick} disabled={!!checkout.error} data-repo={leaf(checkout.folder)} onClick={() => setPicked(checkout.folder)}>
              <GitFork size={14} />
              <span className={styles.name}>{leaf(checkout.folder)}</span>
              <span className={styles.where}>
                {checkout.error ?? l10n.checkoutLine(checkout.branch ?? l10n.detached, checkout.worktree ? l10n.worktree : l10n.mainCheckout)}
              </span>
            </button>
            <Menu
              right
              trigger={(open, toggle) => (
                <IconButton title={l10n.scMore} aria-expanded={open} data-action="repo-menu" onClick={toggle}>
                  <Ellipsis size={14} />
                </IconButton>
              )}
            >
              {(close) => (
                <>
                  <MenuItem
                    onClick={() => {
                      close();
                      void navigator.clipboard.writeText(checkout.path);
                    }}
                  >
                    {l10n.scCopyPath}
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      close();
                      setWorktrees(true);
                    }}
                  >
                    {l10n.scWorktrees}
                  </MenuItem>
                </>
              )}
            </Menu>
          </div>
        ))}
      </Section>
      {deploy && <Deploy dirs={usable.map((c) => c.path)} />}
      {current && <Repo key={current.path} checkout={current} dock={dock} onWorktrees={() => setWorktrees(true)} />}
      {worktrees && <WorktreesDialog onClose={() => setWorktrees(false)} />}
      {review && current && <DiffDialog checkout={current} onClose={() => setReview(false)} />}
    </div>
    <div ref={setDock} />
    </div>
  );
}
