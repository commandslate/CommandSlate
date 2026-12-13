// The deck catalog's interactive data components, as protocol/a2ui-deck-catalog.json
// fixes them: Table, Tree, SortableList, Board and Calendar. Each draws rows
// the plugin gives (a literal list, or bound so plugin_update_data and
// cs.page().data() can move them); what the reader picks, orders or moves is
// written through a binding (a `data` event), and what they press sends an
// action whose context names the row, node, card, day or event.
// rust/engine/src/mcp_server/plugin_catalog.json is the guard's copy of them.
import { CommonSchemas, WeightSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";

/** Rows as Chart takes them: a literal list of objects, or a binding to one. */
const RowList = z.union([z.array(z.record(z.string(), z.unknown())), CommonSchemas.DataBinding]);
/** The name of a field in each row. */
const FieldName = z.string().min(1).max(100);
/** Words the plugin gives a header, button or column. */
const Words = z.string().max(200);

export const MAX_TABLE_COLUMNS = 12;
export const MAX_ROW_ACTIONS = 3;
export const MIN_PAGE_SIZE = 5;
export const MAX_PAGE_SIZE = 100;

/**
 * Rows of data under columns. A sortable column sorts on a click on its
 * header; [selection] lets the reader pick one row or several, written to
 * [value] as the picked row's key (or a list of keys); each row action is a
 * button on every row whose action reads that row; [pageSize] splits the
 * rows into pages.
 */
export const TableApi = {
  name: "Table",
  schema: z
    .object({
      rows: RowList,
      columns: z
        .array(z.object({ key: FieldName, label: Words.optional(), sortable: z.boolean().optional(), align: z.enum(["start", "end"]).optional() }).strict())
        .min(1)
        .max(MAX_TABLE_COLUMNS),
      rowKey: FieldName.optional(),
      title: CommonSchemas.DynamicString.optional(),
      selection: z.enum(["none", "single", "multiple"]).optional(),
      value: CommonSchemas.DataBinding.optional(),
      rowActions: z
        .array(z.object({ label: z.string().min(1).max(60), action: CommonSchemas.Action }).strict())
        .min(1)
        .max(MAX_ROW_ACTIONS)
        .optional(),
      pageSize: z.number().int().min(MIN_PAGE_SIZE).max(MAX_PAGE_SIZE).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * Nested items, `{id, label, caption, icon, children}`, that open and close.
 * Choosing one writes its id to [value] and sends [action], read in that
 * node's place.
 */
export const TreeApi = {
  name: "Tree",
  schema: z
    .object({
      items: RowList,
      label: CommonSchemas.DynamicString.optional(),
      value: CommonSchemas.DataBinding.optional(),
      action: CommonSchemas.Action.optional(),
      expandAll: z.boolean().optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * A list the reader puts in order, by dragging an item's handle or with the
 * keyboard. Each move writes the reordered list back to [items], then sends
 * [action] with `from` and `to`.
 */
export const SortableListApi = {
  name: "SortableList",
  schema: z
    .object({
      items: CommonSchemas.DataBinding,
      labelKey: FieldName.optional(),
      captionKey: FieldName.optional(),
      label: CommonSchemas.DynamicString.optional(),
      action: CommonSchemas.Action.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

export const MAX_BOARD_COLUMNS = 8;

/**
 * Columns of cards. [cards] is one bound list, each card naming its column
 * in [columnKey]; a card dragged (or carried by the keyboard) to another
 * place is written back there, then [moveAction] says what moved where.
 * [cardAction] is a card's own button.
 */
export const BoardApi = {
  name: "Board",
  schema: z
    .object({
      columns: z.union([z.array(z.object({ id: FieldName, title: Words }).strict()).min(1).max(MAX_BOARD_COLUMNS), CommonSchemas.DataBinding]),
      cards: CommonSchemas.DataBinding,
      columnKey: FieldName.optional(),
      titleKey: FieldName.optional(),
      captionKey: FieldName.optional(),
      /** A short line over a card's title (an issue's key), small and set in mono. */
      kickerKey: FieldName.optional(),
      label: CommonSchemas.DynamicString.optional(),
      moveAction: CommonSchemas.Action.optional(),
      cardAction: CommonSchemas.Action.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * A month or a week of days with events on them, `{title, start, end,
 * tone}`. The reader moves between months and weeks; a day pressed sends
 * [dayAction] with its date, an event pressed [eventAction] read in that
 * event's place.
 */
export const CalendarApi = {
  name: "Calendar",
  schema: z
    .object({
      events: RowList.optional(),
      view: z.enum(["month", "week"]).optional(),
      date: CommonSchemas.DynamicString.optional(),
      weekStart: z.enum(["monday", "sunday"]).optional(),
      label: CommonSchemas.DynamicString.optional(),
      dayAction: CommonSchemas.Action.optional(),
      eventAction: CommonSchemas.Action.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};
