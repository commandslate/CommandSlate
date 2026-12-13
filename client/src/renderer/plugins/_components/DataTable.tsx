// The deck catalog's Table: rows under columns, sorted by a click on a
// sortable header (ascending, descending, then the plugin's order), split into
// pages, with a row picked or several ticked (written to the bound value) and
// a few buttons on each row whose actions read that row.
import { createComponentImplementation } from "@a2ui/react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronsUpDown, ChevronRight } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { TableApi } from "../_lib/dataViewApis.ts";
import {
  allState,
  cellText,
  clampPage,
  nextSort,
  pageCount,
  pageOf,
  rowKeyOf,
  selectionOf,
  sortedIndexes,
  toggleAll,
  toggleSelection,
  type Row,
  type SortDirection,
} from "../_lib/dataViews.ts";
import { isHeldPress, useLatest } from "../_lib/latest.ts";
import { boundPath, sendScoped } from "../_lib/scopedAction.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./DataViews.module.scss";

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const asRows = (v: unknown): Row[] => (Array.isArray(v) ? v.map((r) => (r !== null && typeof r === "object" && !Array.isArray(r) ? (r as Row) : {})) : []);

export const PluginTable = createComponentImplementation(TableApi, ({ props, context, accessibilityRef }) => {
  const titleId = useId();
  const rows = useMemo(() => asRows(props.rows), [props.rows]);
  const columns = props.columns;
  const rowKey = props.rowKey ?? "id";
  const [sort, setSort] = useState<{ key: string; direction: SortDirection } | null>(null);
  const [page, setPage] = useState(0);
  const order = useMemo(() => sortedIndexes(rows, sort?.key ?? null, sort?.direction ?? "ascending"), [rows, sort]);
  const size = props.pageSize;
  const pages = size ? pageCount(order.length, size) : 1;
  const current = size ? clampPage(page, order.length, size) : 0;
  const shown = pageOf(order, current, size);
  const keys = shown.map((i) => rowKeyOf(rows[i], i, rowKey));

  const raw = context.componentModel.properties;
  const mode = props.selection ?? "none";
  const picks = mode !== "none";
  // Only a bound value can be written; an unbound table shows its boxes inert.
  const writable = picks && boundPath(raw.value) !== null;
  const selected = selectionOf(props.value);
  // The selection, sort and page as of the last press: presses sent faster than
  // the table redraws each act on what the one before left, and none is lost.
  const selectedNow = useLatest(selected);
  const sortNow = useLatest(sort);
  const pageNow = useLatest(current);
  const write = (next: string[]) => {
    selectedNow.current = mode === "single" ? next.slice(0, 1) : next;
    props.setValue(mode === "single" ? (next[0] ?? "") : next);
  };
  const pick = (key: string) => writable && write(toggleSelection(selectedNow.current, key, mode === "single" ? "single" : "multiple"));
  const goToPage = (step: -1 | 1) => {
    const next = Math.min(pages - 1, Math.max(0, pageNow.current + step));
    pageNow.current = next;
    setPage(next);
  };
  /** The keys of the page the reader is on now, in the sort they are on now. */
  const keysNow = () => {
    const now = sortNow.current;
    return pageOf(sortedIndexes(rows, now?.key ?? null, now?.direction ?? "ascending"), pageNow.current, size).map((i) => rowKeyOf(rows[i], i, rowKey));
  };
  const rowActions = (Array.isArray(raw.rowActions) ? raw.rowActions : []) as { label: string; action: unknown }[];

  const title = text(props.title);
  // A row's name for a screen reader: its first column's cell.
  const nameOf = (i: number) => cellText(rows[i]?.[columns[0].key]) || l10n.dataViews.rowNumber(i + 1);
  const first = order.length === 0 ? 0 : current * (size ?? 0) + 1;

  return (
    <div
      ref={accessibilityRef}
      className={styles.table}
      style={weightStyle(props.weight)}
      onKeyDown={(e) => {
        // A held Enter would press a header, pager or box again on every repeat: it presses once.
        if (isHeldPress(e)) e.preventDefault();
      }}
    >
      {title && (
        <div id={titleId} className={styles.title}>
          {title}
        </div>
      )}
      <div className={styles.tableScroll}>
        <table className={styles.grid} aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : l10n.dataViews.table}>
          <thead>
            <tr>
              {picks && (
                <th scope="col" className={styles.pickCell}>
                  {mode === "multiple" ? (
                    <Checkbox
                      checked={allState(selected, keys)}
                      disabled={!writable || keys.length === 0}
                      aria-label={l10n.dataViews.selectPage}
                      onChange={() => write(toggleAll(selectedNow.current, keysNow()))}
                    />
                  ) : (
                    <span className={styles.hidden}>{l10n.dataViews.select}</span>
                  )}
                </th>
              )}
              {columns.map((col) => {
                const label = col.label ?? col.key;
                const sorted = sort?.key === col.key ? sort.direction : undefined;
                return (
                  <th key={col.key} scope="col" aria-sort={sorted ?? (col.sortable ? "none" : undefined)} className={cx(col.align === "end" && styles.end)}>
                    {col.sortable ? (
                      <button
                        type="button"
                        className={styles.sortButton}
                        onClick={() => {
                          const next = nextSort(sortNow.current, col.key);
                          sortNow.current = next;
                          pageNow.current = 0;
                          setSort(next);
                          setPage(0);
                        }}
                      >
                        <span>{label}</span>
                        {sorted === "ascending" && <ArrowUp size={12} aria-hidden />}
                        {sorted === "descending" && <ArrowDown size={12} aria-hidden />}
                        {sorted === undefined && <ChevronsUpDown size={12} aria-hidden className={styles.sortIdle} />}
                      </button>
                    ) : (
                      label
                    )}
                  </th>
                );
              })}
              {rowActions.length > 0 && (
                <th scope="col" className={styles.end}>
                  <span className={styles.hidden}>{l10n.dataViews.actions}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td className={styles.empty} colSpan={columns.length + (picks ? 1 : 0) + (rowActions.length > 0 ? 1 : 0)}>
                  {l10n.dataViews.noRows}
                </td>
              </tr>
            )}
            {shown.map((i, at) => {
              const key = keys[at];
              const on = selected.includes(key);
              return (
                <tr
                  key={`${key}:${i}`}
                  data-row-key={key}
                  className={cx(on && styles.selectedRow, writable && styles.pickable)}
                  onClick={(e) => {
                    // A click on the row picks it, unless it was on one of its own controls.
                    if ((e.target as HTMLElement).closest("button")) return;
                    pick(key);
                  }}
                >
                  {picks && (
                    <td className={styles.pickCell}>
                      {mode === "multiple" ? (
                        <Checkbox checked={on} disabled={!writable} aria-label={l10n.dataViews.selectRow(nameOf(i))} onChange={() => pick(key)} />
                      ) : (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={on}
                          disabled={!writable}
                          className={styles.radio}
                          aria-label={l10n.dataViews.selectRow(nameOf(i))}
                          onClick={() => pick(key)}
                        />
                      )}
                    </td>
                  )}
                  {columns.map((col) => (
                    <td key={col.key} className={cx(col.align === "end" && styles.end)}>
                      {cellText(rows[i]?.[col.key])}
                    </td>
                  ))}
                  {rowActions.length > 0 && (
                    <td className={cx(styles.end, styles.rowActions)}>
                      {rowActions.map((a, n) => (
                        <Button
                          key={n}
                          type="button"
                          variant="quiet"
                          aria-label={l10n.dataViews.rowAction(a.label, nameOf(i))}
                          onClick={() => void sendScoped(context, a.action, raw.rows, [i], { key, index: i })}
                        >
                          {a.label}
                        </Button>
                      ))}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {size !== undefined && pages > 1 && (
        <div className={styles.pager}>
          <span className={styles.caption} aria-live="polite">
            {l10n.dataViews.showing(first, Math.min(order.length, first + shown.length - 1), order.length)}
          </span>
          <IconButton type="button" aria-label={l10n.dataViews.previousPage} title={l10n.dataViews.previousPage} disabled={current === 0} onClick={() => goToPage(-1)}>
            <ChevronLeft size={14} aria-hidden />
          </IconButton>
          <IconButton type="button" aria-label={l10n.dataViews.nextPage} title={l10n.dataViews.nextPage} disabled={current >= pages - 1} onClick={() => goToPage(1)}>
            <ChevronRight size={14} aria-hidden />
          </IconButton>
        </div>
      )}
    </div>
  );
});
