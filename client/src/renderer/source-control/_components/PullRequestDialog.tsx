import { ArrowRight, ChevronDown, LoaderCircle, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { gitRead, ship, shipPlan, writePullRequestText, type PullRequestText, type ShipPlan } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import { mergeTargets, TARGET_DEFAULT_ARGS, TARGET_REFS_ARGS, type MergeTarget } from "../mergeTargets.ts";
import { isMergeRequest, shipReason } from "../shipText.ts";
import styles from "./PullRequestDialog.module.scss";

/**
 * A pull request (a merge request on GitLab) for the branch into a target
 * the operator can change, from the remote's branches: the title and
 * description start from the commits and are then written by a quick call
 * from the workspace's Create PR prompt, unless the operator types first. A
 * new target replans the request and writes again unless they typed. Opening
 * it pushes the branch first when the plan says so. The page opens when it
 * is made.
 */
export function PullRequestDialog(props: { dir: string; plan: ShipPlan; onClose: () => void }) {
  const [plan, setPlan] = useState(props.plan);
  const merge = isMergeRequest(plan);
  const [title, setTitle] = useState(plan.draft?.title ?? "");
  const [body, setBody] = useState(plan.draft?.body ?? "");
  const [draft, setDraft] = useState(false);
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const commits = plan.draft?.commits ?? [];

  // What was last filled in, so only the operator's own typing counts as an edit.
  const filled = useRef({ title, body });
  const edited = useRef(false);
  const [writing, setWriting] = useState(false);
  const [writeNote, setWriteNote] = useState<string | null>(null);
  // Bumped per request, so a stale answer, or one after closing, is dropped.
  const writeToken = useRef(0);

  const [targets, setTargets] = useState<MergeTarget[] | null>(null);
  const [targetFilter, setTargetFilter] = useState("");
  const [replanning, setReplanning] = useState(false);
  const [checkFailed, setCheckFailed] = useState<string | null>(null);
  // Bumped per target picked, so only the last one's plan lands.
  const planToken = useRef(0);

  /** Asks for written text for [into] and fills it in unless the operator typed first. */
  const write = (into: ShipPlan = plan) => {
    const { branch, target } = into;
    if (!branch || !target) return;
    const token = ++writeToken.current;
    setWriting(true);
    setWriteNote(null);
    const settle = (text: PullRequestText | null) => {
      if (token !== writeToken.current) return;
      setWriting(false);
      if (!text || text.title === undefined || text.body === undefined) {
        setWriteNote(text?.failure === "noHarness" ? l10n.prWriteNoHarness : l10n.prWriteFailed);
      } else if (edited.current) {
        setWriteNote(l10n.prWriteSetAside);
      } else {
        filled.current = { title: text.title, body: text.body };
        setTitle(text.title);
        setBody(text.body);
      }
    };
    writePullRequestText(props.dir, branch, target).then(settle, () => settle(null));
  };
  useEffect(() => {
    write();
    let live = true;
    Promise.all([gitRead(props.dir, TARGET_REFS_ARGS), gitRead(props.dir, TARGET_DEFAULT_ARGS).catch(() => ({ stdout: "" }))]).then(
      ([refs, head]) => live && setTargets(mergeTargets(refs.stdout, head.stdout, plan.branch)),
      () => live && setTargets([]),
    );
    return () => {
      live = false;
      writeToken.current++;
      planToken.current++;
    };
  }, []);

  /** Rewrite replaces the fields, typed words included, unless they type again. */
  const rewrite = () => {
    edited.current = false;
    write();
  };
  const typed = (next: { title?: string; body?: string }) => {
    const now = { title: next.title ?? title, body: next.body ?? body };
    if (now.title !== filled.current.title || now.body !== filled.current.body) edited.current = true;
    if (next.title !== undefined) setTitle(next.title);
    if (next.body !== undefined) setBody(next.body);
  };

  /** Plans the request into [target]; with nothing typed the fields start again from its commits. */
  const retarget = async (target: string) => {
    if (target === plan.target) return;
    const token = ++planToken.current;
    setReplanning(true);
    setCheckFailed(null);
    let fresh: ShipPlan;
    try {
      fresh = { ...(await shipPlan(props.dir, { target })), target };
    } catch (e) {
      if (token !== planToken.current) return;
      // Stays on the picked target, with nothing to open until it checks.
      fresh = { ...plan, target, draft: undefined, request: undefined };
      setCheckFailed((e as Error).message);
    }
    if (token !== planToken.current) return;
    setReplanning(false);
    setPlan(fresh);
    if (edited.current) {
      writeToken.current++;
      setWriting(false);
    } else if (fresh.draft) {
      filled.current = { title: fresh.draft.title, body: fresh.draft.body };
      setTitle(fresh.draft.title);
      setBody(fresh.draft.body);
      write(fresh);
    } else {
      writeToken.current++;
      setWriting(false);
    }
  };

  const open = () =>
    attempt(async () => {
      const done = await ship(props.dir, "openPr", { target: plan.target, title: title.trim(), body, draft });
      if (done.url) window.open(done.url);
    });

  const branch = plan.branch ?? "";
  const target = plan.target ?? "";
  const blocked = replanning ? null : (checkFailed ?? blockedText(plan));
  const needle = targetFilter.trim().toLowerCase();
  const shown = (targets ?? []).filter((t) => t.name.toLowerCase().includes(needle));

  return (
    <Dialog title={merge ? l10n.mrTitle : l10n.prTitle} onClose={props.onClose}>
      <div className={styles.route}>
        <b className={styles.branch}>{branch}</b>
        <ArrowRight size={14} className={styles.arrow} />
        <Menu
          bare
          trigger={(isOpen, toggle) => (
            <Button aria-expanded={isOpen} aria-label={l10n.prTarget} data-action="pr-target" disabled={busy} onClick={toggle}>
              <span className={styles.target}>{target || l10n.prTarget}</span>
              <ChevronDown size={12} />
            </Button>
          )}
        >
          {(close) => (
            <div className={styles.targets} data-panel="pr-targets">
              <Field autoFocus value={targetFilter} placeholder={l10n.prTargetFilter} onChange={(e) => setTargetFilter(e.target.value)} />
              <div className={styles.targetList}>
                {targets === null ? (
                  <span className={styles.note}>{l10n.prTargetsReading}</span>
                ) : shown.length === 0 ? (
                  <span className={styles.note}>{l10n.prTargetsNone}</span>
                ) : (
                  shown.map((each) => (
                    <MenuItem
                      key={each.name}
                      checked={each.name === target}
                      hint={each.isDefault ? l10n.prTargetDefault : undefined}
                      onClick={() => {
                        close();
                        setTargetFilter("");
                        void retarget(each.name);
                      }}
                    >
                      {each.name}
                    </MenuItem>
                  ))
                )}
              </div>
            </div>
          )}
        </Menu>
        {replanning && <LoaderCircle size={14} className={styles.spinning} data-state="pr-replanning" />}
      </div>
      {blocked && (
        <div data-state="pr-blocked">
          <Note>{blocked}</Note>
        </div>
      )}
      <div className={styles.field}>
        <div className={styles.titleRow}>
          <label className={styles.label} htmlFor="pr-title">
            {l10n.prFieldTitle}
          </label>
          {writing ? (
            <span className={styles.writing} data-state="pr-writing">
              <LoaderCircle size={13} className={styles.spinning} />
              {l10n.prWriting}
            </span>
          ) : (
            <Button variant="quiet" disabled={busy || !plan.draft} data-action="pr-rewrite" onClick={rewrite}>
              <Sparkles size={14} />
              {l10n.prRewrite}
            </Button>
          )}
        </div>
        <Field id="pr-title" value={title} autoFocus data-field="pr-title" disabled={busy} onChange={(e) => typed({ title: e.target.value })} />
      </div>
      <label className={styles.field}>
        <span className={styles.label}>{l10n.prFieldBody}</span>
        <TextArea rows={6} value={body} data-field="pr-body" disabled={busy} onChange={(e) => typed({ body: e.target.value })} />
        {writeNote && (
          <span className={styles.note} data-state="pr-write-note">
            {writeNote}
          </span>
        )}
      </label>
      {commits.length > 0 && (
        <div className={styles.commits}>
          <span className={styles.label}>{l10n.prCommits(commits.length)}</span>
          {commits.map((subject, i) => (
            <span key={i} className={styles.commit}>
              {subject}
            </span>
          ))}
        </div>
      )}
      <Checkbox checked={draft} onChange={setDraft} data-action="pr-draft">
        {l10n.prDraft}
      </Checkbox>
      {plan.draft?.pushes && <span className={styles.label}>{l10n.prPushes}</span>}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={busy || replanning || !plan.draft || !title.trim()} data-action="open-pr" onClick={open}>
          {merge ? l10n.mrOpen : l10n.prOpen}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Why [plan]'s target takes no new request, or null when it does. */
function blockedText(plan: ShipPlan): string | null {
  if (plan.draft) return null;
  const branch = plan.branch ?? "";
  const target = plan.target ?? "";
  if (plan.request) return (isMergeRequest(plan) ? l10n.mrAlreadyOpen : l10n.prAlreadyOpen)(branch, target);
  const item = [plan.primary, ...plan.menu].find((each) => each.kind === "openPr");
  if (item?.setup) return l10n.prTargetNeedsSetup;
  return (item && shipReason(item, plan)) ?? l10n.prNothingToPropose(branch, target);
}
