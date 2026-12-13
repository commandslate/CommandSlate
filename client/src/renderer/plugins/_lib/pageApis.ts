// The page catalog's own components, as A2UI schemas: what a plugin's page or
// deck widget may put beside the deck catalog's. They are the app's own
// parts (the bar over a view, the strip of filters, a work item's row and
// pane, a connect page, an accounts dialog) taking plain data, so a plugin's
// page looks as one of CommandSlate's own. docs/plugins/page-catalog.md is
// their reference.
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";

/** An icon by name in every pack (see shared/plugins.ts IconSpec). */
const Icon = z.union([z.string(), z.object({ lucide: z.string(), material: z.string().optional(), phosphor: z.string().optional() })]);

/** A small mark: an image in the plugin's folder (tinted with [color] when given, as a mask) and what it is called. */
const Mark = z.object({ image: z.string().optional(), color: z.string().optional(), name: z.string().optional() });

const Strings = z.record(z.string(), z.string());
const Context = z.record(z.string(), z.unknown());

/** A labelled colour dot, as a tracker's label. */
const Tag = z.object({ name: z.string(), color: z.string().nullish() });

/** A view: the bar (title, sub, the actions at its right) and what is under it. */
export const PageApi = {
  name: "Page",
  schema: z
    .object({
      title: CommonSchemas.DynamicString,
      sub: CommonSchemas.DynamicString.optional(),
      actions: CommonSchemas.ChildList.optional(),
      children: CommonSchemas.ChildList,
      ruled: z.boolean().optional(),
    })
    .strict(),
};

/** A button in a bar or a row: a label with an optional icon, or an icon alone ([label] then is its tooltip). */
export const ActionApi = {
  name: "Action",
  schema: z
    .object({
      label: z.string().optional(),
      icon: Icon.optional(),
      iconOnly: z.boolean().optional(),
      title: z.string().optional(),
      variant: z.enum(["primary", "danger", "subtle", "quiet"]).optional(),
      disabled: z.boolean().optional(),
      spinning: z.boolean().optional(),
      name: z.string(),
      context: Context.optional(),
      /** Marks drawn overlapping before the label, in place of the icon, such as the trackers an accounts button covers. */
      marks: z.array(Mark).max(4).optional(),
    })
    .strict(),
};

/** A strip over a list: something to know, and what to do about it. */
export const NoticeApi = {
  name: "Notice",
  schema: z
    .object({
      text: z.string(),
      actionLabel: z.string().optional(),
      busy: z.boolean().optional(),
      name: z.string().optional(),
      context: Context.optional(),
    })
    .strict(),
};

const Facet = z.object({ value: z.string(), count: z.number() });

/** The row of filters over a list: search, one-click toggles, menus and chips, and a way out of them. */
export const FilterBarApi = {
  name: "FilterBar",
  schema: z
    .object({
      search: z.string().optional(),
      searchPlaceholder: z.string().optional(),
      /** [color]: a dot before the label, as the list's own group of that value wears (a #hex). */
      toggles: z
        .array(
          z.object({
            filter: z.string(),
            value: z.string(),
            label: z.string(),
            count: z.number(),
            on: z.boolean(),
            color: z
              .string()
              .regex(/^#[0-9a-f]{3,8}$/i)
              .optional(),
          }),
        )
        .optional(),
      menus: z.array(z.object({ filter: z.string(), all: z.string(), value: z.string().nullable(), facets: z.array(Facet) })).optional(),
      chips: z.array(z.object({ filter: z.string(), value: z.string(), label: z.string(), count: z.number(), on: z.boolean(), mark: Mark.optional() })).optional(),
      clearLabel: z.string().optional(),
      filtered: z.boolean().optional(),
      /** Components at the row's end, after the filters: the view's own controls (a SegmentedControl, a sort Select). */
      end: CommonSchemas.ChildList.optional(),
    })
    .strict(),
};

/** A list with an optional pane beside it, the list scrolling on its own. */
export const SplitApi = {
  name: "Split",
  schema: z
    .object({
      children: CommonSchemas.ChildList,
      aside: CommonSchemas.ComponentId.optional(),
      empty: z.string().optional(),
      note: z.string().optional(),
      listName: z.string().optional(),
    })
    .strict(),
};

/** A group's heading in a list: its colour, name and count, then a rule to the edge. */
export const SectionHeaderApi = {
  name: "SectionHeader",
  schema: z.object({ title: z.string(), count: z.number(), color: z.string().nullish() }).strict(),
};

/** One work item of a list. */
export const ItemRowApi = {
  name: "ItemRow",
  schema: z
    .object({
      item: z.string(),
      itemKey: z.string(),
      title: z.string(),
      priority: z.number().optional(),
      priorityName: z.string().optional(),
      mark: Mark.optional(),
      tags: z.array(Tag).optional(),
      subline: z.string().optional(),
      thread: z.string().optional(),
      threadHint: z.string().optional(),
      updatedAt: z.string().optional(),
      url: z.string().optional(),
      openLabel: z.string().optional(),
      selected: z.boolean().optional(),
      name: z.string().optional(),
    })
    .strict(),
};

/** Before anything is connected: what it is for, and each provider with its Connect. */
export const ConnectPageApi = {
  name: "ConnectPage",
  schema: z
    .object({
      headline: z.string(),
      lead: z.string(),
      providers: z.array(z.object({ id: z.string(), mark: Mark.optional(), title: z.string(), about: z.string(), waiting: z.boolean().optional(), context: Context.optional() })),
      connectLabel: z.string(),
      cancelLabel: z.string(),
      /** What a provider's button sends, with its [context] (else {provider}): "connect" unless named. */
      actionName: z.string().optional(),
      /** Quieter ways on, under the providers. */
      more: z
        .array(z.object({ label: z.string(), name: z.string(), context: Context.optional() }))
        .max(3)
        .optional(),
      busy: z.boolean().optional(),
      note: z.string().optional(),
      error: z.string().nullish(),
    })
    .strict(),
};

const Status = z.object({ id: z.string(), name: z.string(), color: z.string().nullish() });

/** A work item's pane beside the list: its fields, description and comments, with status moves and a comment box where it takes writes. */
export const ItemDetailApi = {
  name: "ItemDetail",
  schema: z
    .object({
      item: z.record(z.string(), z.unknown()),
      itemKey: z.string(),
      title: z.string(),
      url: z.string().optional(),
      status: Status.nullish(),
      team: z.string().nullish(),
      priority: z.number().optional(),
      priorityName: z.string().optional(),
      tags: z.array(Tag).optional(),
      description: z.string().nullish(),
      thread: z.string().nullish(),
      writable: z.boolean().optional(),
      block: z.string().nullish(),
      strings: Strings,
    })
    .strict(),
};

/** Every sign-in, its sites shown here or not, their rules, signing in again or out, and adding another. */
export const AccountsDialogApi = {
  name: "AccountsDialog",
  schema: z
    .object({
      title: z.string(),
      lead: z.string(),
      accounts: z.array(
        z.object({
          id: z.string(),
          provider: z.string(),
          name: z.string(),
          about: z.string(),
          warn: z.boolean().optional(),
          mark: Mark.optional(),
          disconnectHint: z.string().optional(),
          sites: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              status: z.string().optional(),
              shown: z.boolean(),
              noAccess: z.string().optional(),
              rules: z
                .object({
                  title: z.string(),
                  events: z.array(z.object({ event: z.string(), label: z.string(), value: z.string().nullable() })),
                  names: z.union([z.array(z.string()), z.literal("failed")]).nullable(),
                  agentsMayClose: z.boolean(),
                })
                .optional(),
            }),
          ),
        }),
      ),
      add: z.array(z.object({ provider: z.string(), label: z.string() })),
      busy: z.boolean().optional(),
      waiting: z.string().optional(),
      refused: z.string().nullish(),
      strings: Strings,
    })
    .strict(),
};

/** A form for a new work item: account, team, title, description, priority and labels, read from the plugin as it is filled. */
export const NewItemDialogApi = {
  name: "NewItemDialog",
  schema: z
    .object({
      priorities: z.array(z.string()),
      strings: Strings,
      /** What the form starts filled with, e.g. a proposal being edited; labels are matched by name once read. */
      initial: z
        .object({
          connectionId: z.string().optional(),
          teamId: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          priority: z.number().int().min(0).optional(),
          labelNames: z.array(z.string()).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
};

/** A place to drop files on, which also opens a file picker when pressed; [name] is sent with the files' handles. */
export const FileDropApi = {
  name: "FileDrop",
  schema: z
    .object({
      label: z.string(),
      hint: z.string().optional(),
      accept: z.enum(["images", "any"]).optional(),
      multiple: z.boolean().optional(),
      busy: z.boolean().optional(),
      name: z.string(),
      context: Context.optional(),
    })
    .strict(),
};

/** A colour shown as itself: a chip, its label and hex, and how it reads on [on] when given. */
export const ColorSwatchApi = {
  name: "ColorSwatch",
  schema: z
    .object({
      color: z.string(),
      label: z.string().optional(),
      sub: z.string().optional(),
      on: z.string().optional(),
      min: z.number().optional(),
      size: z.enum(["small", "large"]).optional(),
    })
    .strict(),
};

/** A colour the operator can change with the system's colour picker; [name] is sent with the new `value`. */
export const ColorInputApi = {
  name: "ColorInput",
  schema: z
    .object({
      value: z.string(),
      label: z.string().optional(),
      sub: z.string().optional(),
      disabled: z.boolean().optional(),
      name: z.string(),
      context: Context.optional(),
    })
    .strict(),
};
