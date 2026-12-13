// The row of filters over a list: search, toggles one click each, menus
// that name what they are set to, chips with a mark, and a way out of them;
// at its end, the view's own controls the plugin puts there ([end]).
// Each change goes to the plugin as the action `filter` {filter, value}, the
// search as filter "search", and the way out as `clearFilters`.
import { createComponentImplementation } from "@a2ui/react";
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Count } from "../../ui/Count.tsx";
import { Field } from "../../ui/Field.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Spacer } from "../../ui/Text.tsx";
import { members } from "./Layout.tsx";
import { FilterBarApi } from "../_lib/pageApis.ts";
import { usePage } from "../_lib/pageContext.ts";
import styles from "./FilterBar.module.scss";
import { Mark, type MarkSpec } from "./Mark.tsx";

type Facet = { value: string; count: number };

function FilterMenu(props: { all: string; value: string | null; facets: Facet[]; name: string; onPick: (value: string | null) => void }) {
  if (props.facets.length === 0 && !props.value) return null;
  return (
    <Menu
      trigger={(expanded, toggle) => (
        <button className={styles.chip} aria-expanded={expanded} data-set={props.value !== null} data-filter={props.name} onClick={toggle}>
          <span className={styles.chipName}>{props.value ?? props.all}</span>
          <ChevronDown size={13} className={styles.chevron} />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem checked={props.value === null} onClick={() => (props.onPick(null), close())}>
            {props.all}
          </MenuItem>
          {props.facets.map((facet) => (
            <MenuItem key={facet.value} checked={props.value === facet.value} onClick={() => (props.onPick(facet.value), close())}>
              <span className={styles.facet}>{facet.value}</span>
              <Count value={facet.count} />
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}

/** A toggle: its dot (in [color]) or mark, its label, and how many it would show, in a pill of its own. */
function ToggleChip(props: { label: string; count: number; on: boolean; name: string; value: string; mark?: ReactNode; color?: string; onToggle: () => void }) {
  return (
    <button className={styles.chip} aria-pressed={props.on} data-set={props.on} data-filter={props.name} data-value={props.value} onClick={props.onToggle}>
      {props.mark ?? (props.color && <span className={styles.dot} style={{ background: props.color }} />)}
      <span className={styles.chipName}>{props.label}</span>
      <span className={styles.chipCount}>{props.count}</span>
    </button>
  );
}

export const PluginFilterBar = createComponentImplementation(FilterBarApi, ({ props, buildChild }) => {
  const { emit } = usePage();
  const [search, setSearch] = useState(props.search ?? "");
  // The plugin may clear it.
  useEffect(() => setSearch(props.search ?? ""), [props.search]);
  const pick = (filter: string, value: string | null) => emit("filter", { filter, value });
  const toggles = props.toggles ?? [];
  const chips = props.chips ?? [];
  // One toggle with a dot gives them all one, as a list's groups all wear one: a plain grey where none is given.
  const dotted = toggles.some((t) => t.color);
  return (
    <div className={styles.toolbar}>
      <label className={styles.search}>
        <Search size={14} />
        <Field
          placeholder={props.searchPlaceholder}
          value={search}
          data-action="search"
          onChange={(e) => {
            setSearch(e.target.value);
            pick("search", e.target.value);
          }}
        />
      </label>
      {toggles.length > 1 && (
        <>
          {toggles.map((t) => (
            <ToggleChip
              key={t.value}
              name={t.filter}
              value={t.value}
              label={t.label}
              count={t.count}
              on={t.on}
              color={t.color ?? (dotted ? "var(--cs-text-tertiary)" : undefined)}
              onToggle={() => pick(t.filter, t.on ? null : t.value)}
            />
          ))}
          <span className={styles.rule} />
        </>
      )}
      {(props.menus ?? []).map((m) => (
        <FilterMenu key={m.filter} name={m.filter} all={m.all} value={m.value} facets={m.facets} onPick={(value) => pick(m.filter, value)} />
      ))}
      <Spacer />
      {chips.length > 1 &&
        chips.map((c) => (
          <ToggleChip
            key={c.value}
            name={c.filter}
            value={c.value}
            label={c.label}
            mark={c.mark ? <Mark mark={c.mark as MarkSpec} /> : undefined}
            count={c.count}
            on={c.on}
            onToggle={() => pick(c.filter, c.on ? null : c.value)}
          />
        ))}
      {props.filtered && props.clearLabel && (
        <button className={styles.clear} data-action="clear-filters" onClick={() => emit("clearFilters")}>
          <X size={13} />
          {props.clearLabel}
        </button>
      )}
      {props.end && <span className={styles.end}>{members(props.end, buildChild)}</span>}
    </div>
  );
});
