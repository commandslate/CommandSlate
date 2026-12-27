// The model picker: a chip that opens a panel read from the right, where the
// chip is: a rail of agent tabs on the right edge, the open agent's searchable
// model list beside it, its reasoning levels in a column to the left, and the
// extra along the foot. The engine stores the pick; the agent takes it up when
// it next starts.
import { ChevronDown, ChevronUp, ChevronsUpDown, Download, Network, Search, Star, TriangleAlert, Zap } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import type { Provider } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { cx } from "../ui/cx.ts";
import { Menu } from "../ui/Menu.tsx";
import { Spacer } from "../ui/Text.tsx";
import { AccessToggle, ConfirmFullAccess, useAccessServed } from "./AccessPicker.tsx";
import { favouriteKey, toggleFavourite, useFavourites } from "./favourites.ts";
import styles from "./ModelPicker.module.scss";
import { ModelLogo, ProviderLogo } from "./ProviderLogo.tsx";
import { boostWords, describePick, effortIsHeavy, effortName, isAddedAgent, modelName, useEveryAgentRuns, useProvider, type Model, type Tuning, type TuningPick } from "./providers.ts";
import { POPPED_WINDOW, showSettings, useStore } from "../store.ts";
import { MAX_ATTEMPTS } from "../attempts/_lib/attempts.ts";

const FAVOURITES = "favourites";

function BoostIcon(props: { boost: string; size: number }) {
  return props.boost === "ultracode" ? <Network size={props.size} /> : <Zap size={props.size} />;
}

function matches(model: Model, provider: Provider, query: string): boolean {
  return [model.id, model.name, model.description ?? "", provider.name].some((text) => text.toLowerCase().includes(query));
}

/** A model in the list, and the agent it runs on. */
type Row = { agent: Provider; model: Model };

/**
 * [agents] are the tabs: the agent the pick is on, and every other one a
 * pick may move to. The reasoning column is the open tab's agent's, so a
 * level picked there goes to the agent in view; the extra stays the picked
 * agent's.
 */
function Panel(props: {
  provider: Provider;
  agents: Provider[];
  tuning: Tuning;
  onPick: (pick: TuningPick) => void;
  close: () => void;
  onFullAccess?: () => void;
  barred?: (agent: Provider) => string | undefined;
  noBoost?: boolean;
  also?: readonly Tuning[];
  onAlso?: (also: Tuning[]) => void;
}) {
  const { provider, agents, tuning, onPick: pickTuning } = props;
  const boost = props.noBoost ? undefined : provider.boost;
  const favourites = useFavourites();
  const mac = useStore((s) => s.machine?.platform) === "darwin";
  const [tab, setTab] = useState(provider.id);
  const [query, setQuery] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const asked = query.trim().toLowerCase();
  const onFavourites = tab === FAVOURITES;
  const shown = agents.find((a) => a.id === tab) ?? provider;
  // A pick the list no longer has still shows, so it is never run unseen.
  const modelsOf = (agent: Provider): Model[] => {
    const unlisted = agent.id === tuning.provider && tuning.model !== undefined && !agent.models.some((m) => m.id === tuning.model);
    return unlisted ? [{ id: tuning.model!, name: tuning.model!, primary: true }, ...agent.models] : agent.models;
  };
  const starred = (row: Row) => favourites.has(favouriteKey(row.agent.id, row.model.id));
  const rowsOf = (agent: Provider): Row[] => modelsOf(agent).map((model) => ({ agent, model }));
  const listed = onFavourites ? agents.flatMap(rowsOf).filter(starred) : rowsOf(shown);
  const rows = listed
    .filter((row) => onFavourites || row.model.primary || showMore || asked !== "")
    .filter((row) => asked === "" || matches(row.model, row.agent, asked));
  const folded = onFavourites || showMore || asked !== "" ? 0 : listed.filter((row) => !row.model.primary).length;
  const canFold = !onFavourites && asked === "" && showMore && listed.some((row) => !row.model.primary);
  const isPicked = (row: Row) => row.agent.id === tuning.provider && row.model.id === tuning.model;
  // An agent whose CLI is not on this machine can be looked at, not moved to.
  // One the caller bars (a read-only teammate on an agent that cannot keep it so) is greyed with why.
  const barred = (agent: Provider) => props.barred?.(agent);
  const missing = (agent: Provider) => (!agent.installed && agent.id !== tuning.provider) || barred(agent) !== undefined;

  // try1: the other models the task is tried on, each its own thread. The pick is the first attempt.
  const also = props.also ?? [];
  const alsoAt = (row: Row) => also.findIndex((t) => t.provider === row.agent.id && t.model === row.model.id);
  const toggleAlso = (row: Row) => {
    if (!props.onAlso || missing(row.agent) || isPicked(row)) return;
    const at = alsoAt(row);
    if (at >= 0) return props.onAlso(also.filter((_, i) => i !== at));
    if (1 + also.length < MAX_ATTEMPTS) props.onAlso([...also, { provider: row.agent.id, model: row.model.id }]);
  };
  const pickModel = (row: Row, shift = false) => {
    if (shift && props.onAlso) return toggleAlso(row);
    if (missing(row.agent)) return;
    void pickTuning({ provider: row.agent.id, model: row.model.id });
    // Another agent is a question asked outside the panel.
    if (row.agent.id !== tuning.provider) props.close();
  };
  // The reasoning column is the open tab's agent's: a level picked under
  // another agent moves the pick to that agent, at that level.
  const reasoner = onFavourites ? provider : shown;
  const reasoning = reasoner.id === tuning.provider ? tuning.effort : undefined;
  const pickEffort = (effort: string) => {
    if (reasoner.id === tuning.provider) return void pickTuning({ effort });
    if (missing(reasoner)) return;
    void pickTuning({ provider: reasoner.id, model: reasoner.defaultModel, effort });
    props.close();
  };
  const stepEffort = (delta: number) => {
    const at = reasoner.efforts.indexOf(reasoning ?? reasoner.defaultEffort ?? "");
    const next = reasoner.efforts[at + delta];
    if (next) pickEffort(next);
  };
  const selectTab = (next: string) => (setTab(next), setHighlight(0), setShowMore(false));
  const tabs = [FAVOURITES, ...agents.map((a) => a.id)];

  const onKey = (event: KeyboardEvent) => {
    const digit = (event.metaKey || event.ctrlKey) && /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
    const row = digit ? rows[digit - 1] : undefined;
    if (digit) {
      event.preventDefault();
      if (row) pickModel(row);
    } else if (event.key === "Tab") {
      event.preventDefault();
      const step = event.shiftKey ? tabs.length - 1 : 1;
      selectTab(tabs[(tabs.indexOf(tab) + step) % tabs.length] ?? provider.id);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) setHighlight((highlight + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const at = rows[highlight];
      // Shift+Enter adds or takes off another attempt and leaves the panel open for the next.
      if (at && event.shiftKey && props.onAlso) toggleAlso(at);
      else if (at) (pickModel(at), props.close());
    } else if (query === "" && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      stepEffort(event.key === "ArrowRight" ? 1 : -1);
    }
  };

  // Slate runs the models downloaded here; Settings is only in the main window.
  const localModels = !onFavourites && shown.id === "slate" && !POPPED_WINDOW;
  const boostOn = boost !== undefined && tuning.boost === boost;
  const heavy = tuning.effort !== undefined && effortIsHeavy(tuning.effort);
  return (
    <div className={styles.panel} onKeyDown={onKey}>
      <div className={styles.columns}>
        {reasoner.efforts.length > 0 && (
          <div className={styles.reasoning} data-reasoning-of={reasoner.id}>
            <div className={styles.eyebrow}>{l10n.reasoning}</div>
            <div className={styles.efforts} role="radiogroup" aria-label={l10n.reasoning}>
              {reasoner.efforts.map((effort) => {
                const picked = effort === reasoning;
                const warn = effortIsHeavy(effort);
                return (
                  <button
                    key={effort}
                    className={cx(styles.effort, picked && styles.lit)}
                    role="radio"
                    aria-checked={picked}
                    data-effort={effort}
                    aria-disabled={missing(reasoner) || undefined}
                    onClick={() => pickEffort(effort)}
                  >
                    <span className={cx(styles.bar, styles.short, picked && styles.barOn)} />
                    <span className={cx(styles.name, picked && styles.picked, warn && picked && styles.warn)}>{effortName(effort)}</span>
                    {warn && <TriangleAlert size={12} className={styles.warn} />}
                  </button>
                );
              })}
            </div>
            {heavy && <div className={styles.heavy}>{l10n.usesMoreLimits}</div>}
          </div>
        )}
        <div className={styles.models}>
          <div className={styles.eyebrow} data-models-of={tab}>
            {onFavourites ? l10n.modelPickerFavourites : shown.name}
          </div>
          <label className={styles.search}>
            <Search size={14} />
            <input
              autoFocus
              value={query}
              placeholder={l10n.modelPickerSearch}
              spellCheck={false}
              onChange={(event) => (setQuery(event.target.value), setHighlight(0))}
            />
          </label>
          <div className={styles.list} role="listbox">
            {!onFavourites && barred(shown) !== undefined && (
              <div className={styles.none} data-note="barred">
                {barred(shown)}
              </div>
            )}
            {!onFavourites && barred(shown) === undefined && missing(shown) && (
              <div className={styles.none} data-note="not-installed">
                {l10n.agentNotInstalled(shown.name)}
              </div>
            )}
            {rows.length === 0 && (
              <div className={styles.none}>
                {asked !== "" ? l10n.modelPickerNoMatches : onFavourites ? l10n.modelPickerNoFavourites : localModels ? l10n.localModels.menuEmpty : l10n.modelPickerNoMatches}
              </div>
            )}
            {rows.map((row, index) => {
              const { agent, model: m } = row;
              const picked = isPicked(row);
              const attempt = alsoAt(row);
              const lit = index === highlight;
              const star = starred(row);
              return (
                <div
                  key={favouriteKey(agent.id, m.id)}
                  className={cx(styles.row, lit && styles.lit)}
                  role="option"
                  aria-selected={picked || attempt >= 0}
                  aria-disabled={missing(agent)}
                  data-model={m.id}
                  data-agent={agent.id}
                  data-attempt={attempt >= 0 ? attempt + 2 : undefined}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={(event) => pickModel(row, event.shiftKey)}
                >
                  <span className={cx(styles.bar, (picked || attempt >= 0) && styles.barOn)} />
                  {(onFavourites || agent.id === "slate") && <ModelLogo agent={agent.id} model={m.id} size={14} />}
                  <span className={styles.words}>
                    <span className={cx(styles.name, (picked || attempt >= 0) && styles.picked)}>{m.name}</span>
                    {m.description && <span className={styles.description}>{m.description}</span>}
                  </span>
                  {/* With other attempts, every model the task is tried on wears its number; the pick is the first. */}
                  {(attempt >= 0 || (picked && also.length > 0)) && (
                    <span className={styles.attempt} title={l10n.attempts.attemptNumber(attempt >= 0 ? attempt + 2 : 1)}>
                      {attempt >= 0 ? attempt + 2 : 1}
                    </span>
                  )}
                  {lit && index < 9 && <span className={styles.shortcut}>{l10n.digitShortcut(mac, index + 1)}</span>}
                  {star || lit ? (
                    <button
                      className={cx(styles.star, star && styles.starOn)}
                      title={star ? l10n.modelPickerUnstar : l10n.modelPickerStar}
                      data-star={m.id}
                      onClick={(event) => (event.stopPropagation(), toggleFavourite(agent.id, m.id))}
                    >
                      <Star size={14} fill={star ? "currentColor" : "none"} />
                    </button>
                  ) : (
                    <span className={styles.starGap} />
                  )}
                </div>
              );
            })}
            {(folded > 0 || canFold) && (
              <button className={styles.fold} data-action="more-models" onClick={() => (setShowMore(!showMore), setHighlight(0))}>
                <span>{canFold ? l10n.modelPickerShowLess : l10n.modelPickerShowMore(folded)}</span>
                <ChevronsUpDown size={14} />
              </button>
            )}
            {localModels && asked === "" && (
              <button className={styles.fold} data-action="local-models" onClick={() => (props.close(), showSettings(true, "localModels"))}>
                <span>{l10n.localModels.fromMenu}</span>
                <Download size={14} />
              </button>
            )}
          </div>
        </div>
        <div className={styles.rail} role="tablist" aria-orientation="vertical">
          <button
            className={styles.tab}
            role="tab"
            aria-selected={onFavourites}
            title={l10n.modelPickerFavourites}
            data-tab={FAVOURITES}
            onClick={() => selectTab(FAVOURITES)}
          >
            <Star size={16} className={onFavourites ? styles.starOn : undefined} fill={onFavourites ? "currentColor" : "none"} />
          </button>
          {agents.map((agent) => (
            <button
              key={agent.id}
              className={styles.tab}
              role="tab"
              aria-selected={tab === agent.id}
              aria-disabled={barred(agent) !== undefined || undefined}
              title={barred(agent) ?? l10n.modelPickerModelsOf(agent.name)}
              data-tab={agent.id}
              onClick={() => selectTab(agent.id)}
            >
              <ProviderLogo id={agent.id} size={16} />
            </button>
          ))}
        </div>
      </div>
      {props.onAlso && (
        <div className={styles.tryLine} data-attempts={1 + also.length}>
          <span>{also.length === 0 ? l10n.attempts.pickerHint : l10n.attempts.pickerMany(1 + also.length)}</span>
          {also.length > 0 && (
            <button className={styles.tryClear} data-action="clear-attempts" onClick={() => props.onAlso?.([])}>
              {l10n.attempts.pickerOne}
            </button>
          )}
        </div>
      )}
      {(props.onFullAccess || boost) && (
        <div className={styles.foot}>
          {boost && (
            <button
              className={styles.boost}
              aria-pressed={boostOn}
              data-action="boost"
              title={boostOn ? boostWords(boost).on : boostWords(boost).off}
              onClick={() => void pickTuning({ boost: !boostOn })}
            >
              <BoostIcon boost={boost} size={12} />
              {boostWords(boost).name}
            </button>
          )}
          <Spacer />
          {props.onFullAccess && <AccessToggle onFull={props.onFullAccess} />}
        </div>
      )}
    </div>
  );
}

/** An added agent that is no longer there, so a thread still on it can be moved to another. */
const removedAgent = (id: string): Provider => ({ id, name: l10n.acpAgents.removed, installed: false, takesTurns: false, steer: "none", models: [], efforts: [] });

/**
 * The quiet chip on a composer's foot line, and the panel it opens. It
 * shows [tuning] and reports a pick; who stores the pick is the caller's.
 * With `access` its foot also holds the workspace's tool approval. With
 * `oneAgent` it offers the pick's own agent alone; otherwise every agent
 * the engine can run a chat on has a tab, and a model picked under another
 * one is reported with its `provider`. [barred] says why an agent may not
 * be picked here, which greys its tab and models. With `noBoost` the
 * agent's extra is not offered: a teammate's chat takes none. With
 * `field` the chip is a full-size control, as a settings row's select is;
 * [label] shows in place of the model and level (an automatic pick says so).
 * With [onAlso] (a thread not started yet, on an engine with try1), a
 * Shift-click adds a model as another attempt at the task, up to
 * MAX_ATTEMPTS with the pick; [also] are those added, and the chip then
 * shows every model's mark and how many.
 */
export function ModelPicker(props: {
  tuning: Tuning | null;
  onPick: (pick: TuningPick) => void;
  access?: boolean;
  oneAgent?: boolean;
  barred?: (agent: Provider) => string | undefined;
  noBoost?: boolean;
  field?: boolean;
  /** The chip starts its row, so the panel lines up with its left edge. */
  start?: boolean;
  label?: string;
  also?: readonly Tuning[];
  onAlso?: (also: Tuning[]) => void;
}) {
  const { tuning } = props;
  const listed = useProvider(tuning?.provider);
  const provider = listed ?? (tuning && isAddedAgent(tuning.provider) ? removedAgent(tuning.provider) : undefined);
  const everyAgent = useStore((s) => s.providers);
  const everyAgentRuns = useEveryAgentRuns();
  const served = useAccessServed();
  // Asked outside the menu, which closes when the question is clicked.
  const [confirming, setConfirming] = useState(false);
  if (!tuning || !provider) return null;
  const access = props.access && served;
  const agents = everyAgentRuns && !props.oneAgent ? everyAgent : [provider];
  const also = props.onAlso ? (props.also ?? []) : [];
  const many = also.length > 0;
  return (
    <>
      <Menu
        up
        right={!props.start}
        bare
        trigger={(open, toggle) => (
          <button
            className={cx(styles.chip, props.field && styles.field)}
            aria-expanded={open}
            data-action="model"
            data-attempts={many ? 1 + also.length : undefined}
            title={many ? [tuning, ...also].map((t) => describePick(everyAgent.find((p) => p.id === t.provider) ?? provider, t)).join("\n") : describePick(provider, tuning)}
            onClick={toggle}
          >
            {many ? (
              <span className={styles.chipStack}>
                {[tuning, ...also].map((t, i) => (
                  <ModelLogo key={i} agent={t.provider} model={t.model} size={13} />
                ))}
              </span>
            ) : (
              <ModelLogo agent={provider.id} model={tuning.model} size={props.field ? 14 : 13} />
            )}
            {many ? (
              <span className={styles.chipModel}>{l10n.attempts.chip(1 + also.length)}</span>
            ) : props.label ? (
              <span className={styles.chipModel}>{props.label}</span>
            ) : (
              <>
                <span className={styles.chipModel}>{tuning.model ? modelName(provider, tuning.model) : provider.name}</span>
                {tuning.effort && <span className={styles.chipEffort}>{effortName(tuning.effort)}</span>}
              </>
            )}
            {tuning.boost && !many && (
              <span className={styles.chipBoost}>
                <BoostIcon boost={tuning.boost} size={12} />
              </span>
            )}
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
      >
        {(close) => (
          <Panel
            provider={provider}
            agents={agents}
            tuning={tuning}
            onPick={props.onPick}
            close={close}
            barred={props.barred}
            noBoost={props.noBoost}
            also={also}
            onAlso={props.onAlso}
            onFullAccess={access ? () => (close(), setConfirming(true)) : undefined}
          />
        )}
      </Menu>
      {confirming && <ConfirmFullAccess onClose={() => setConfirming(false)} />}
    </>
  );
}
