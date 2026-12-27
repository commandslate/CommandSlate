// `TeammateHome`: a bot's Home. Four lanes - what needs the operator, what
// it is doing, what its automations will do next, and what is done - beside
// its Memory, lasting facts its next chat starts with, which the operator
// reads and edits here.
import { Bot, Brain, CalendarClock, CircleCheck, CircleHelp, GitBranch, Inbox, Pause, Pencil, Play, Plus, ShieldAlert, ShieldCheck, Ticket, Undo2, Zap } from "lucide-react";
import { useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Count } from "../../ui/Count.tsx";
import { Dot, type DotState } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import styles from "./TeammateHome.module.scss";

export type HomeKind = "question" | "approval" | "thread" | "ticket" | "refused" | "threadRunning" | "automation" | "run";

/** One card on a lane, as the engine's teammateHome gives it. */
export type HomeItem = {
  id: string;
  kind: HomeKind;
  title: string;
  /** A line under the title: the question, the trigger, the last result. */
  detail?: string;
  /** When, already worded ("in 2 h", "09:00 tomorrow", "5 min ago"). */
  when?: string;
  /** What [when] is in full, on hover: a run's time and what started it. */
  whenTitle?: string;
  state?: DotState;
  paused?: boolean;
  /** A run that was missed at its time, and ran once later. */
  caughtUp?: boolean;
  /** For a refused trigger: the mod or source that asked. */
  source?: string;
};

export type HomeLanes = { needsYou: HomeItem[]; inProgress: HomeItem[]; planned: HomeItem[]; closed: HomeItem[] };

export type HomeMemory = { memory: string; canUndoMemory: boolean };

export type HomeActions = {
  onOpen?: (item: HomeItem) => void;
  onDismiss?: (item: HomeItem) => void;
  onPause?: (item: HomeItem, paused: boolean) => void;
  onRunNow?: (item: HomeItem) => void;
  /** Opens the dialog on a new automation, from the Planned lane's head. */
  onNewAutomation?: () => void;
  /** Opens the dialog on an automation's card. */
  onEditAutomation?: (item: HomeItem) => void;
  onAllow?: (item: HomeItem) => void;
  onSaveMemory?: (text: string) => Promise<void> | void;
  onUndoMemory?: () => void;
};

const KIND_ICON: Record<HomeKind, typeof Bot> = {
  question: CircleHelp,
  approval: ShieldCheck,
  thread: GitBranch,
  ticket: Ticket,
  refused: ShieldAlert,
  threadRunning: GitBranch,
  automation: Zap,
  run: CircleCheck,
};

function Card(props: { item: HomeItem; showKind: boolean } & HomeActions) {
  const { item, showKind } = props;
  const Icon = KIND_ICON[item.kind];
  const actions: ReactNode[] = [];
  if (item.kind === "refused" && props.onAllow) {
    actions.push(
      <Button key="allow" variant="subtle" data-action="allow-source" onClick={() => props.onAllow?.(item)}>
        {l10n.home.allow}
      </Button>,
    );
  }
  if (item.kind === "automation" && props.onPause) {
    actions.push(
      <IconButton key="pause" title={item.paused ? l10n.home.resume : l10n.home.pause} data-action="pause-automation" onClick={() => props.onPause?.(item, !item.paused)}>
        {item.paused ? <Play size={14} /> : <Pause size={14} />}
      </IconButton>,
    );
  }
  if (item.kind === "automation" && props.onRunNow && !item.paused) {
    actions.push(
      <IconButton key="run" title={l10n.home.runNow} data-action="run-automation" onClick={() => props.onRunNow?.(item)}>
        <Zap size={14} />
      </IconButton>,
    );
  }
  if (item.kind === "automation" && props.onEditAutomation) {
    actions.push(
      <IconButton key="edit" title={l10n.automation.edit} data-action="edit-automation" onClick={() => props.onEditAutomation?.(item)}>
        <Pencil size={14} />
      </IconButton>,
    );
  }
  if ((item.kind === "thread" || item.kind === "ticket" || item.kind === "refused") && props.onDismiss) {
    actions.push(
      <Button key="dismiss" variant="quiet" data-action="dismiss" onClick={() => props.onDismiss?.(item)}>
        {l10n.home.dismiss}
      </Button>,
    );
  }
  const opens = (props.onOpen && item.kind !== "automation" && item.kind !== "refused") || (item.kind === "automation" && props.onEditAutomation);
  const onTitle = item.kind === "automation" ? props.onEditAutomation : props.onOpen;
  return (
    <li className={styles.card} data-kind={item.kind} data-paused={item.paused || undefined}>
      <div className={styles.cardHead}>
        <span className={styles.icon} title={showKind ? undefined : l10n.home.kinds[item.kind]}>
          <Icon size={13} aria-hidden />
        </span>
        {showKind && <span className={styles.kind}>{l10n.home.kinds[item.kind]}</span>}
        {item.state && <Dot state={item.state} />}
        {item.paused && <span className={styles.tag}>{l10n.home.paused}</span>}
        {item.caughtUp && <span className={styles.tag}>{l10n.home.caughtUp}</span>}
        {item.when && <span className={styles.when} title={item.whenTitle}>{item.when}</span>}
        {actions.length > 0 && <div className={styles.actions}>{actions}</div>}
      </div>
      {opens ? (
        <button type="button" className={styles.titleLink} data-action="open" onClick={() => onTitle?.(item)}>
          {item.title}
        </button>
      ) : (
        <span className={styles.title}>{item.title}</span>
      )}
      {item.detail && <p className={styles.detail}>{item.detail}</p>}
    </li>
  );
}

function Lane(props: { name: string; icon: typeof Bot; empty: string; items: HomeItem[]; lane: string; loud?: boolean; foot?: ReactNode; head?: ReactNode } & HomeActions) {
  const { name, icon: Icon, empty, items, lane, loud, foot, head, ...actions } = props;
  return (
    <section className={styles.lane} data-lane={lane} data-loud={(loud && items.length > 0) || undefined} aria-label={name}>
      <header className={styles.laneHead}>
        <Icon size={14} aria-hidden />
        <h3>{name}</h3>
        {items.length > 0 && <Count value={items.length} />}
        {head && <span className={styles.laneAction}>{head}</span>}
      </header>
      {items.length === 0 ? (
        <p className={styles.laneEmpty}>{empty}</p>
      ) : (
        <ul className={styles.cards}>
          {items.map((item) => (
            <Card key={item.id} item={item} showKind={lane === "needsYou"} {...actions} />
          ))}
        </ul>
      )}
      {foot}
    </section>
  );
}

function MemoryNote(props: { text: string; canUndo: boolean } & Pick<HomeActions, "onSaveMemory" | "onUndoMemory">) {
  const { text, canUndo } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (draft === null || !props.onSaveMemory) return;
    setSaving(true);
    try {
      await props.onSaveMemory(draft);
      setDraft(null);
    } catch {
      // Refused: the draft stays open, and the Home says why.
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={styles.note}>
      <div className={styles.noteHead}>
        <span className={styles.noteAbout}>{l10n.home.memoryAbout}</span>
        {draft === null && canUndo && props.onUndoMemory && (
          <IconButton title={l10n.home.undo} data-action="undo-memory" onClick={() => props.onUndoMemory?.()}>
            <Undo2 size={14} />
          </IconButton>
        )}
        {draft === null && props.onSaveMemory && (
          <Button variant="quiet" data-action="edit-memory" onClick={() => setDraft(text)}>
            {l10n.home.edit}
          </Button>
        )}
      </div>
      {draft === null ? (
        text.trim() ? <pre className={styles.noteText}>{text}</pre> : <p className={styles.noteEmpty}>{l10n.home.empty}</p>
      ) : (
        <>
          <TextArea className={styles.noteEditor} value={draft} rows={10} onChange={(e) => setDraft(e.target.value)} autoFocus />
          <div className={styles.noteButtons}>
            <Button variant="quiet" onClick={() => setDraft(null)} disabled={saving}>
              {l10n.home.cancel}
            </Button>
            <Button variant="primary" data-action="save-memory" onClick={() => void save()} disabled={saving || draft === text}>
              {l10n.home.save}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** A bot's Home: its lanes, then its memory. */
export function TeammateHome(props: { lanes: HomeLanes; memory: HomeMemory | null; error?: string | null; runsWhenClosed?: boolean } & HomeActions) {
  const { lanes, memory, error, runsWhenClosed, ...actions } = props;
  return (
    <div className={styles.home}>
      {error && (
        <div className={styles.error} data-home-error>
          <Refusal>{error}</Refusal>
        </div>
      )}
      <div className={styles.lanes}>
        <Lane lane="needsYou" name={l10n.home.needsYou} icon={Inbox} empty={l10n.home.needsYouEmpty} items={lanes.needsYou} loud {...actions} />
        <div className={styles.board}>
          <Lane lane="inProgress" name={l10n.home.inProgress} icon={Bot} empty={l10n.home.inProgressEmpty} items={lanes.inProgress} {...actions} />
          <Lane
            lane="planned"
            name={l10n.home.planned}
            icon={CalendarClock}
            empty={l10n.home.plannedEmpty}
            items={lanes.planned}
            head={
              actions.onNewAutomation && (
                <IconButton title={l10n.automation.add} aria-label={l10n.automation.add} data-action="new-automation" onClick={actions.onNewAutomation}>
                  <Plus size={14} />
                </IconButton>
              )
            }
            foot={<p className={styles.laneFoot}>{runsWhenClosed ? l10n.home.runsWhenClosed : l10n.home.onlyWhileOpen}</p>}
            {...actions}
          />
          <Lane lane="closed" name={l10n.home.closed} icon={CircleCheck} empty={l10n.home.closedEmpty} items={lanes.closed} {...actions} />
        </div>
      </div>
      <aside className={styles.memory} aria-label={l10n.home.memory}>
        <header className={styles.laneHead}>
          <Brain size={14} aria-hidden />
          <h3>{l10n.home.memory}</h3>
        </header>
        {memory && (
          <MemoryNote text={memory.memory} canUndo={memory.canUndoMemory} onSaveMemory={actions.onSaveMemory} onUndoMemory={actions.onUndoMemory} />
        )}
      </aside>
    </div>
  );
}
