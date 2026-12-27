import { Check } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { ImportableConversation } from "../../engine/wire.ts";
import { leaf, within } from "../lib/paths.ts";
import { since } from "../lib/time.ts";
import { l10n } from "../l10n.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { failureReason, importableConversations, importConversation, selectThread, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { cx } from "../ui/cx.ts";
import { Dialog, DialogActions } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { Spinner } from "./_components/Spinner.tsx";
import styles from "./ImportConversationsDialog.module.scss";

type Outcome = { state: "working" } | { state: "done" } | { state: "failed"; why: string };

const keyOf = (c: ImportableConversation) => `${c.provider}:${c.session}`;

/**
 * The conversations held in Claude Code and Codex on this computer, to bring
 * into the open space as threads: the ones from the space's folders, or any
 * folder's with the tick taken off. The newest one brought in opens; a
 * refusal stays on its row.
 */
export function ImportConversationsDialog(props: { onClose: () => void }) {
  const into = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const space = into?.label;
  const home = useStore((s) => s.machine?.home);
  const [found, setFound] = useState<{ conversations: ImportableConversation[]; more: number } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [hereOnly, setHereOnly] = useState(true);
  const [query, setQuery] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>(new Map());
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let live = true;
    importableConversations().then(
      (reply) => live && setFound(reply),
      (e: unknown) => live && (setFound({ conversations: [], more: 0 }), setRefused(failureReason(e))),
    );
    return () => {
      live = false;
    };
  }, []);

  const all = found?.conversations ?? [];
  const some = all.some((c) => c.folder);
  // With none from the space's folders there is nothing to narrow to.
  const narrowed = some && hereOnly;
  const rows = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((c) => (!narrowed || c.folder) && words.every((w) => `${c.title}\n${c.cwd}`.toLowerCase().includes(w)));
  }, [all, narrowed, query]);
  // Only what is on screen is brought in, so a tick hidden by the search never is by surprise.
  const picked = rows.filter((c) => ticked.has(keyOf(c)) && outcomes.get(keyOf(c))?.state !== "done");
  const failed = [...outcomes.values()].filter((o) => o.state === "failed").length;

  const tick = (key: string, on: boolean) =>
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const run = async () => {
    setRunning(true);
    const settle = (c: ImportableConversation, outcome: Outcome) => setOutcomes((now) => new Map(now).set(keyOf(c), outcome));
    let opens: string | null = null;
    let refusals = 0;
    for (const c of picked) {
      settle(c, { state: "working" });
      try {
        const id = await importConversation(c);
        opens ??= id;
        settle(c, { state: "done" });
      } catch (e) {
        refusals += 1;
        settle(c, { state: "failed", why: failureReason(e) });
      }
    }
    setRunning(false);
    if (opens) selectThread(opens);
    if (refusals === 0) props.onClose();
  };

  return (
    <Dialog wide title={into?.threadsHome ? l10n.importConversations.titleThreads : l10n.importConversations.title(space ?? "")} onClose={props.onClose}>
      <p className={styles.lead}>{l10n.importConversations.lead}</p>
      <div className={styles.tools}>
        <Field autoFocus type="search" value={query} placeholder={l10n.importConversations.search} aria-label={l10n.importConversations.search} data-field="import-search" onChange={(e) => setQuery(e.target.value)} />
        {some && (
          <Checkbox checked={hereOnly} disabled={running} data-action="import-here-only" onChange={setHereOnly}>
            {l10n.importConversations.hereOnly}
          </Checkbox>
        )}
      </div>
      <div className={styles.list} data-panel="importable">
        {found === null && (
          <div className={styles.reading}>
            <Spinner size={14} />
            {l10n.importConversations.reading}
          </div>
        )}
        {found !== null && !refused && rows.length === 0 && <Note>{all.length === 0 ? l10n.importConversations.nothing : l10n.importConversations.noMatches}</Note>}
        {rows.map((c) => (
          <Row key={keyOf(c)} conversation={c} home={home} ticked={ticked.has(keyOf(c))} outcome={outcomes.get(keyOf(c))} locked={running} onTick={(on) => tick(keyOf(c), on)} />
        ))}
        {found !== null && found.more > 0 && !narrowed && !query && <Note>{l10n.importConversations.more(found.more)}</Note>}
      </div>
      {refused && <Refusal>{refused}</Refusal>}
      {failed > 0 && !running && <Refusal>{l10n.importConversations.partly(failed)}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose} disabled={running}>
          {failed > 0 ? l10n.close : l10n.cancel}
        </Button>
        <Button variant="primary" disabled={picked.length === 0 || running} data-action="confirm-import" onClick={() => void run()}>
          {running ? l10n.importConversations.running : l10n.importConversations.run(picked.length)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** One conversation: its agent, title, folder and age, then how its import went. */
function Row(props: { conversation: ImportableConversation; home?: string; ticked: boolean; outcome?: Outcome; locked: boolean; onTick: (on: boolean) => void }) {
  const { conversation: c, outcome } = props;
  const age = since(c.at);
  const facts = [c.folder ? leaf(c.folder) : within(c.cwd, props.home), l10n.ago(age.unit, age.count), c.imported && l10n.importConversations.already];
  return (
    <div className={cx(styles.row, props.ticked && styles.ticked)} data-importable={c.session}>
      <Checkbox
        checked={props.ticked}
        disabled={props.locked || outcome?.state === "done"}
        aria-label={l10n.importConversations.pick(c.title)}
        data-action="pick-conversation"
        onChange={props.onTick}
      />
      <ProviderLogo id={c.provider} size={14} />
      <span className={styles.what}>
        <span className={styles.title} title={c.title}>
          {c.title}
        </span>
        <span className={styles.facts} title={c.folder ? c.cwd : `${c.cwd} (${l10n.importConversations.noFolder})`}>
          {facts.filter(Boolean).join(" · ")}
        </span>
        {outcome?.state === "failed" && <Refusal>{outcome.why}</Refusal>}
      </span>
      {outcome?.state === "working" && <Spinner size={13} />}
      {outcome?.state === "done" && <Check size={13} className={styles.done} aria-label={l10n.importConversations.done} />}
    </div>
  );
}
