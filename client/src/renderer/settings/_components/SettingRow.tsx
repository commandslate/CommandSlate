import { ChevronRight, LayoutDashboard, RotateCcw } from "lucide-react";
import { createContext, useContext, useId, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { matchesSearch } from "../_lib/model.ts";
import styles from "./SettingRow.module.scss";

/** A search in progress: its words, and the category whose section is drawn, whose name every row of it answers to. */
export type SettingsSearch = { asked: readonly string[]; category: string };

/** Set while Settings shows search results: each row then marks whether it answers the search. */
export const SettingsSearchContext = createContext<SettingsSearch | null>(null);

/** The title of the group a row is in, which a row answers to as well as its own words. */
const GroupTitle = createContext<string | undefined>(undefined);

/** Whether a row with these words answers the search: "hit" or "miss", or nothing with no search. A row of its own make puts it in `data-search`. */
export function useSearchMark(texts: (string | undefined)[]): "hit" | "miss" | undefined {
  const search = useContext(SettingsSearchContext);
  const group = useContext(GroupTitle);
  if (!search) return undefined;
  return matchesSearch(search.asked, [search.category, group, ...texts]) ? "hit" : "miss";
}

/** What a setting row adds when its value can differ from a default: the mark that it does, and putting it back. */
export type Changed = {
  /** The setting differs from its default: a dot beside its name, and Reset beside its control. */
  changed?: boolean;
  onReset?: () => void;
};

/** The dot after a changed setting's name. */
export function ChangedDot() {
  return <span className={styles.dot} title={l10n.settingsChanged} aria-label={l10n.settingsChanged} role="img" data-changed />;
}

/** Puts one setting back to its default, quietly, beside its control. */
function ResetButton(props: { name?: string; onReset: () => void }) {
  return (
    <Button
      variant="quiet"
      className={styles.reset}
      title={props.name ? l10n.settingsResetOne(props.name) : l10n.settingsReset}
      aria-label={props.name ? l10n.settingsResetOne(props.name) : l10n.settingsReset}
      data-action="reset-setting"
      onClick={props.onReset}
    >
      <RotateCcw size={12} />
      {l10n.settingsReset}
    </Button>
  );
}

/** A setting's name, with the dot when it is changed. */
function Name(props: { name: string; changed?: boolean }) {
  return (
    <div className={styles.name}>
      {props.name}
      {props.changed && <ChangedDot />}
    </div>
  );
}

/**
 * One setting: what it is and what it does on the left, its control on the
 * right. [words] are more names a search finds it by; [logo] is a mark before them.
 */
export function SettingRow(props: { name: string; about?: ReactNode; children: ReactNode; disabled?: boolean; words?: string; logo?: ReactNode } & Changed) {
  const mark = useSearchMark([props.name, typeof props.about === "string" ? props.about : undefined, props.words]);
  return (
    <div className={styles.row} aria-disabled={props.disabled} data-search={mark}>
      {props.logo}
      <div className={styles.words}>
        <Name name={props.name} changed={props.changed} />
        {props.about && <div className={styles.about}>{props.about}</div>}
      </div>
      <div className={styles.control}>
        {props.changed && props.onReset && <ResetButton name={props.name} onReset={props.onReset} />}
        {props.children}
      </div>
    </div>
  );
}

/** A setting too wide for the right edge: its words, then the control across the row below them. */
export function SettingBlock(props: { name?: string; about?: string; children?: ReactNode; words?: string } & Changed) {
  const mark = useSearchMark([props.name, props.about, props.words]);
  const reset = props.changed && props.onReset && <ResetButton name={props.name} onReset={props.onReset} />;
  return (
    <div className={styles.block} data-search={mark}>
      {(props.name || props.about) && (
        <div className={styles.blockHead}>
          <div className={styles.words}>
            {props.name && <Name name={props.name} changed={props.changed} />}
            {props.about && <div className={styles.about}>{props.about}</div>}
          </div>
          {reset}
        </div>
      )}
      {props.children}
    </div>
  );
}

/** The tag that says a setting is saved with the open space rather than for the whole app. */
export function ScopeTag() {
  return (
    <span className={styles.scope} title={l10n.settingsWorkspaceScopeTooltip} data-scope="workspace">
      <LayoutDashboard size={12} />
      {l10n.settingsWorkspaceScopeTag}
    </span>
  );
}

/**
 * A group of settings, under a heading when the page's own does not already
 * say it, with any action for the whole group beside it. [workspace] marks
 * every setting in it as saved with the open space. [flat] drops the box
 * round the rows, for a dialog: its rows sit on the heading's left edge,
 * between hairlines. [note] is a line about the whole group, under its
 * heading. [compact] draws short rows, each one's words on one line.
 */
export function SettingGroup(props: { title?: string; action?: ReactNode; note?: string; workspace?: boolean; flat?: boolean; compact?: boolean; children: ReactNode }) {
  const title = (props.title || props.workspace) && (
    <div className={styles.titleLine}>
      {props.title && <h3 className={styles.title}>{props.title}</h3>}
      {props.workspace && <ScopeTag />}
    </div>
  );
  return (
    <section className={cx(styles.group, props.flat && styles.flat, props.compact && styles.compact)}>
      {props.action ? (
        <div className={styles.heading}>
          {title}
          <div className={styles.action}>{props.action}</div>
        </div>
      ) : (
        title
      )}
      {props.note && <div className={styles.note}>{props.note}</div>}
      <GroupTitle.Provider value={props.title}>
        <div className={styles.rows}>{props.children}</div>
      </GroupTitle.Provider>
    </section>
  );
}

/**
 * The settings few people change, folded away at the bottom of a section.
 * Closed until opened, except while searching, so a match inside shows.
 * [changed] dots the fold when something inside differs from its default.
 * [title] names a fold that is not a section's Advanced.
 */
export function SettingAdvanced(props: { children: ReactNode; title?: string; changed?: boolean; open?: boolean }) {
  const searching = useContext(SettingsSearchContext) !== null;
  const [open, setOpen] = useState(props.open ?? false);
  const shown = open || searching;
  const body = useId();
  return (
    <div className={styles.advanced} data-advanced>
      <button type="button" className={styles.fold} aria-expanded={shown} aria-controls={body} data-action="advanced" disabled={searching} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className={styles.chevron} />
        {props.title ?? l10n.settingsAdvanced}
        {props.changed && !shown && <ChangedDot />}
      </button>
      {shown && (
        <div className={styles.folded} id={body}>
          {props.children}
        </div>
      )}
    </div>
  );
}

/**
 * One part of a section made of several (Connections' tools, Diagnostics
 * beside Privacy), under its own heading; a deep link to `<page>#<id>`
 * scrolls to it.
 */
export function SettingPart(props: { id: string; title?: string; children: ReactNode }) {
  return (
    <div className={styles.part} data-settings-part={props.id}>
      {props.title && <h2 className={styles.partTitle}>{props.title}</h2>}
      {props.children}
    </div>
  );
}
