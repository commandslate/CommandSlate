import { AArrowDown, AArrowUp, ArrowRight, ChevronDown, ChevronUp, ChevronsDownUp, ChevronsUpDown, GitBranch, GitMerge, Info, MessageSquarePlus, RefreshCw, Search, Send, X } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";

import type { Checkout, ShipItem } from "../../../engine/wire.ts";
import { leaf, repoName } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { ask, gitRead, sendToThread, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { readSummary, reviewMessage, type ReviewComment, type Scope, type Summary } from "../diffSummary.ts";
import { hidesLandedFiles, landedInto } from "../landedDiff.ts";
import { isMergeRequest, shipReason } from "../shipText.ts";
import { useRepo } from "../useRepo.ts";
import { useShipSteps } from "../useShipSteps.tsx";
import styles from "./DiffDialog.module.scss";
import { DiffFile } from "./DiffFile.tsx";

const SCOPES: Scope[] = ["all", "committed", "uncommitted"];
/** The code's size in pixels: where it starts and how far A- and A+ take it. */
const TEXT = { initial: 12, min: 9, max: 20 };
/**
 * The ship steps in the foot's Actions menu, in a fixed order so a row never
 * moves: the branch's own steps, then, apart, the ones that land it on the target.
 */
const SHARE = ["push", "openPr", "viewPr"];
const LAND = ["pushToMain", "mergeLocal"];
const NO_COMMENTS: ReviewComment[] = [];

/**
 * What a checkout's branch changed against its target: the counts, each
 * file with its lines on demand, comments on those lines sent to the agent
 * as one review, and the commit and ship steps at the foot. Given more
 * [checkouts] than the one it opens on, tabs across the top switch between
 * them; each keeps its own pending comments, sent as that repo's review.
 */
export function DiffDialog(props: { checkout: Checkout; checkouts?: readonly Checkout[]; onClose: () => void }) {
  const all = props.checkouts?.some((c) => c.folder === props.checkout.folder) ? props.checkouts : [props.checkout];
  const [folder, setFolder] = useState(props.checkout.folder);
  /** The side the picked repo's pane slides in from: none until a tab is picked. */
  const [from, setFrom] = useState<"start" | "end" | undefined>(undefined);
  const checkout = all.find((c) => c.folder === folder) ?? props.checkout;
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [scope, setScope] = useState<Scope>("all");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [stamp, setStamp] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  /** Each repo's pending comments, by its folder. */
  const [pending, setPending] = useState<Record<string, ReviewComment[]>>({});
  const comments = pending[checkout.folder] ?? NO_COMMENTS;
  const setComments = (change: (had: ReviewComment[]) => ReviewComment[]) => setPending((all) => ({ ...all, [checkout.folder]: change(all[checkout.folder] ?? []) }));
  const [text, setText] = useState(TEXT.initial);
  const [folded, setFolded] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchFilter, setBranchFilter] = useState("");
  /** Another repo's tab: its own target, files and filter, from the start. */
  const switchTo = (next: string) => {
    if (next === checkout.folder) return;
    const order = all.map((each) => each.folder);
    setFrom(order.indexOf(next) > order.indexOf(checkout.folder) ? "end" : "start");
    setFolder(next);
    setPicked(undefined);
    setSummary(null);
    setFailed(null);
    setFilter("");
    setOpen(new Set());
    setLoaded(new Set());
    setBranches([]);
    setBranchFilter("");
    setShownAnyway(false);
  };

  const workspaceDir = useStore((s) => s.workspaceDir);
  const served = useStore((s) => s.status?.capabilities?.includes("wset1") ?? false);
  // A thread in Main mode always diffs against the local trunk.
  const mergesToMain = useStore((s) => {
    // Only a thread's deck has a thread behind it: the hub's and a teammate's do not.
    const record = s.view !== "thread" ? undefined : (s.threads.find((t) => t.id === s.threadId) as Record<string, unknown> | undefined);
    return record?.merge_to_main === true;
  });
  // A landed branch's files are on its base already: "Merged into main", the files behind Show anyway.
  const landings = useStore((s) => (s.view === "thread" && s.threadId ? s.threadRows[s.threadId]?.git?.landings : undefined));
  const into = picked ? null : landedInto(landings, checkout);
  const [shownAnyway, setShownAnyway] = useState(false);
  const repo = useRepo(checkout, picked);
  const { dir, plan, status } = repo;
  // Until the plan answers, and without one (its refusal is shown below), the
  // branch's own base, so a slow plan (an older engine still running the host
  // CLI) never leaves the dialog empty. Never HEAD while a base is known: a
  // clean tree against HEAD reads as "No changes" and hides the work.
  const target = picked ?? plan?.target ?? checkout.base ?? (repo.planned ? "HEAD" : undefined);
  const dirty = status.staged.length + status.changes.length;
  const hideLanded = hidesLandedFiles(into, dirty, scope, shownAnyway);

  // `status` is a new object after every reread, so a write here or an
  // agent's edit rereads the summary too.
  useEffect(() => {
    if (!target) return;
    let live = true;
    // Read per load, so a base changed in Settings applies on the next one; with no workspace it is Remote main.
    const local = mergesToMain
      ? Promise.resolve(true)
      : workspaceDir && served
        ? ask({ type: "workspaceSettings", workspaceDir }, "workspaceSettings").then((r) => r.values.diff_base === "local", () => false)
        : Promise.resolve(false);
    local.then((local) => readSummary(dir, target, scope, local)).then(
      (read) => {
        if (!live) return;
        setSummary(read);
        setFailed(null);
        setLoaded(new Set());
        setStamp((n) => n + 1);
      },
      (e: Error) => live && setFailed(e.message),
    );
    return () => {
      live = false;
    };
  }, [dir, target, scope, status, mergesToMain, workspaceDir, served]);

  useEffect(() => {
    gitRead(dir, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]).then(
      (out) => setBranches(out.stdout.split("\n").filter((name) => name && !name.endsWith("/HEAD"))),
      () => setBranches([]),
    );
  }, [dir]);

  const steps = useShipSteps(repo, picked);

  const files = summary?.files ?? [];
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? files.filter((file) => file.path.toLowerCase().includes(needle)) : files;
  }, [files, filter]);
  const unloaded = files.filter((file) => !loaded.has(file.path)).length;
  const toggle = (path: string) => {
    const next = new Set(open);
    if (!next.delete(path)) next.add(path);
    setOpen(next);
  };

  const send = async () => {
    if (comments.length === 0) return;
    if (!(await sendToThread(reviewMessage(comments)))) return setFailed(l10n.diffSendFailed);
    // Another repo's comments still wait to be sent: the dialog stays for them.
    const waiting = Object.entries(pending).some(([each, its]) => each !== checkout.folder && its.length > 0);
    if (!waiting) return props.onClose();
    setComments(() => []);
  };

  const request = plan ? isMergeRequest(plan) : false;
  // An open request on a branch pushed before (it has an upstream): a push
  // updates the request, such as an agent's fix for its failing checks.
  const updatesRequest = plan?.request?.open === true && !!plan.upstream;
  const label = (item: ShipItem): string => {
    switch (item.kind) {
      case "openPr":
        return request ? l10n.diffCreateMr : l10n.diffCreatePr;
      case "viewPr":
        return request ? l10n.diffViewMr : l10n.diffViewPr;
      case "pushToMain":
        return l10n.ship.pushToMain(plan?.target ?? "");
      case "push":
        return updatesRequest ? l10n.diffPushToRequest : l10n.diffPushBranch;
      default:
        return l10n.diffMergeLocal(plan?.target ?? "");
    }
  };
  const pick = (kinds: string[]) => kinds.flatMap((kind) => plan?.menu.filter((item) => item.kind === kind) ?? []);
  const share = pick(SHARE);
  const land = pick(LAND);
  const row = (item: ShipItem, close: () => void, danger?: boolean) => (
    <MenuItem
      key={item.kind}
      danger={danger}
      disabled={repo.busy || !item.enabled}
      hint={plan ? shipReason(item, plan) : undefined}
      onClick={() => {
        close();
        steps.act(item);
      }}
    >
      <span data-ship={item.kind}>{label(item)}</span>
    </MenuItem>
  );

  return (
    <>
    <Dialog
      wide
      title={l10n.diffTitle(repoName(checkout))}
      onClose={props.onClose}
      actions={
        <>
          <span className={styles.pending} data-pending={comments.length}>
            <MessageSquarePlus size={12} />
            {l10n.diffPending(comments.length)}
          </span>
          <Button variant="primary" disabled={comments.length === 0} title={l10n.diffSendReviewTitle} data-action="send-review" onClick={() => void send()}>
            <Send size={12} />
            {l10n.diffSendReview}
          </Button>
          <IconButton title={l10n.close} data-action="close-diff" onClick={props.onClose}>
            <X size={14} />
          </IconButton>
        </>
      }
    >
      <div className={styles.body} style={{ "--diff-text": `${text}px` } as CSSProperties} data-dialog="diff">
        {all.length > 1 && (
          <div className={styles.repos} role="tablist" aria-label={l10n.diffRepos}>
            {all.map((each) => {
              const waiting = pending[each.folder]?.length ?? 0;
              return (
                <button key={each.folder} className={styles.repo} role="tab" aria-selected={each.folder === checkout.folder} data-repo-tab={leaf(each.folder)} onClick={() => switchTo(each.folder)}>
                  {repoName(each)}
                  {waiting > 0 && (
                    <span className={styles.waiting} title={l10n.diffPending(waiting)}>
                      {waiting}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {/* Keyed by its repo, so a picked tab's pane is new and slides in. */}
        <div key={checkout.folder} className={styles.pane} role={all.length > 1 ? "tabpanel" : undefined} data-from={from}>
        {!folded && (
          <div className={styles.facts}>
            <div className={styles.into}>
              <span className={styles.mark}>
                <GitBranch size={14} />
              </span>
              <span className={styles.branch} title={l10n.diffBranch}>
                {plan?.branch ?? checkout.branch ?? l10n.detached}
              </span>
              <ArrowRight size={14} aria-label={l10n.diffTarget} />
              <Menu
                bare
                trigger={(isOpen, toggleMenu) => (
                  <button className={styles.target} title={l10n.diffTargetTip} aria-haspopup="menu" aria-expanded={isOpen} data-action="pick-target" onClick={toggleMenu}>
                    {target ?? ""}
                    <ChevronDown size={12} />
                  </button>
                )}
              >
                {(close) => (
                  <div className={styles.targets}>
                    <Field autoFocus value={branchFilter} placeholder={l10n.diffTargetFilter} onChange={(e) => setBranchFilter(e.target.value)} />
                    <div className={styles.targetList}>
                      {branches
                        .filter((name) => name.toLowerCase().includes(branchFilter.trim().toLowerCase()))
                        .map((name) => (
                          <MenuItem
                            key={name}
                            checked={name === target}
                            onClick={() => {
                              close();
                              setPicked(name);
                            }}
                          >
                            {name}
                          </MenuItem>
                        ))}
                    </div>
                  </div>
                )}
              </Menu>
              {summary && (
                <span className={styles.stats} data-fact="counts">
                  <span className={styles.stat}>{l10n.diffCommits(summary.commits)}</span>
                  <span className={styles.stat}>{l10n.diffFilesChanged(files.length)}</span>
                  <ChangeCount added={summary.added} removed={summary.removed} />
                </span>
              )}
            </div>
            {summary && summary.added + summary.removed > 0 && (
              <span className={styles.split} aria-hidden>
                {summary.added > 0 && <i data-cell="added" style={{ flexGrow: summary.added }} />}
                {summary.removed > 0 && <i data-cell="removed" style={{ flexGrow: summary.removed }} />}
              </span>
            )}
            <div className={styles.where} title={l10n.diffComputedIn(dir)}>
              {target && <span>{l10n.diffAgainst(target)}</span>}
              <span className={styles.dir}>{dir}</span>
            </div>
            {unloaded > 0 && (
              <div className={styles.notice}>
                <Info size={14} />
                <span>{l10n.diffNotLoadedNotice(unloaded)}</span>
                <Button data-action="view-diff" disabled={files.length === 0} onClick={() => setOpen(new Set(files.map((file) => file.path)))}>
                  {l10n.diffViewDiff}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className={styles.tools}>
          <div className={styles.scopes} role="radiogroup" aria-label={l10n.diffScopes}>
            {SCOPES.map((each) => (
              <button key={each} className={styles.scope} role="radio" aria-checked={scope === each} title={l10n.diffScopeTitle[each]} data-scope={each} onClick={() => setScope(each)}>
                {l10n.diffScope[each]}
              </button>
            ))}
          </div>
          <label className={styles.filter}>
            <Search size={13} />
            <input value={filter} placeholder={l10n.diffFilter} data-field="diff-filter" onChange={(e) => setFilter(e.target.value)} />
            <span className={styles.shown}>{l10n.diffShown(shown.length, files.length)}</span>
          </label>
          <IconButton title={l10n.diffExpand} disabled={shown.length === 0} data-action="expand-files" onClick={() => setOpen(new Set(shown.map((file) => file.path)))}>
            <ChevronsUpDown size={14} />
          </IconButton>
          <IconButton title={l10n.diffCollapse} disabled={open.size === 0} data-action="collapse-files" onClick={() => setOpen(new Set())}>
            <ChevronsDownUp size={14} />
          </IconButton>
          <span className={styles.rule} aria-hidden />
          <IconButton title={l10n.diffSmaller} disabled={text <= TEXT.min} data-action="smaller-code" onClick={() => setText(text - 1)}>
            <AArrowDown size={14} />
          </IconButton>
          <IconButton title={l10n.diffLarger} disabled={text >= TEXT.max} data-action="larger-code" onClick={() => setText(text + 1)}>
            <AArrowUp size={14} />
          </IconButton>
          <IconButton title={folded ? l10n.scExpand : l10n.scCollapse} aria-expanded={!folded} data-action="fold-facts" onClick={() => setFolded(!folded)}>
            {folded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </IconButton>
        </div>

        <div className={styles.files}>
          {into && hideLanded && (
            <div className={styles.landed} data-diff="landed">
              <GitMerge size={14} aria-hidden />
              <span>{l10n.diffMergedInto(into)}</span>
              <button type="button" className={styles.showAnyway} data-action="show-landed-files" onClick={() => setShownAnyway(true)}>
                {l10n.diffShowAnyway}
              </button>
            </div>
          )}
          {summary && !hideLanded && shown.length === 0 && <Note>{files.length === 0 ? l10n.noChanges : l10n.diffNoMatch}</Note>}
          {summary &&
            !hideLanded &&
            shown.map((file) => (
              <DiffFile
                key={`${dir} ${file.path}`}
                dir={dir}
                file={file}
                scope={scope}
                base={summary.base}
                stamp={stamp}
                open={open.has(file.path)}
                onToggle={() => toggle(file.path)}
                onLoaded={(path) => setLoaded((had) => new Set(had).add(path))}
                comments={comments.filter((comment) => comment.path === file.path)}
                onComment={(comment) => setComments((had) => [...had, comment])}
                onRemove={(id) => setComments((had) => had.filter((comment) => comment.id !== id))}
              />
            ))}
        </div>

        <div className={styles.hint}>
          <MessageSquarePlus size={12} />
          {l10n.diffCommentHint}
        </div>

        <div className={styles.foot}>
          <div className={styles.ship}>
            <span className={styles.state}>
              {dirty > 0 && <span data-state="dirty">{l10n.diffUncommitted(dirty)}</span>}
            </span>
            <IconButton title={l10n.refresh} disabled={repo.busy} data-action="refresh-diff" onClick={() => void repo.refresh()}>
              <RefreshCw size={14} />
            </IconButton>
            <Menu
              up
              right
              trigger={(isOpen, toggleMenu) => (
                <Button
                  variant="primary"
                  disabled={share.length + land.length === 0}
                  title={l10n.diffActionsTitle}
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  data-action="ship-actions"
                  onClick={toggleMenu}
                >
                  {l10n.diffActions}
                  <ChevronDown size={12} />
                </Button>
              )}
            >
              {(close) => (
                <>
                  {share.map((item) => row(item, close))}
                  {share.length > 0 && land.length > 0 && <MenuSeparator />}
                  {land.map((item) => row(item, close, true))}
                </>
              )}
            </Menu>
          </div>
          {(failed ?? repo.note) && <Refusal>{failed ?? repo.note}</Refusal>}
        </div>
        </div>
      </div>
    </Dialog>
    {steps.dialogs}
    </>
  );
}
