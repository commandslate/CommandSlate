// The page catalog's frame: Page (the view and its bar), Action (a button
// in the bar or a row), Notice (a strip over a list), Split (a list with a
// pane beside it) and SectionHeader (a group's heading in a list).
import { createComponentImplementation, useA2uiSurface } from "@a2ui/react";
import type { ResolvedChildRef } from "@a2ui/web_core/v1_0";
import { TriangleAlert } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { members } from "../../plugins/_components/Layout.tsx";
import { View } from "../../shell/View.tsx";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note } from "../../ui/Text.tsx";
import type { IconSpec } from "../../../shared/plugins.ts";
import { PluginIcon } from "../_lib/iconSpec.tsx";
import { Mark, type MarkSpec } from "./Mark.tsx";
import { ActionApi, NoticeApi, PageApi, SectionHeaderApi, SplitApi } from "../_lib/pageApis.ts";
import { usePage } from "../_lib/pageContext.ts";
import styles from "./PageParts.module.scss";

/** Page-owned bands and portals that manage their own full-bleed layout or render outside flow. */
const PAGE_DIRECT = new Set(["Notice", "FilterBar", "Split", "ConnectPage", "AccountsDialog", "NewItemDialog"]);
/** Page-owned main panes that already own flex growth and vertical scrolling. */
const PAGE_MAIN = new Set(["Split", "ConnectPage"]);

export const PluginPageView = createComponentImplementation(PageApi, ({ props, buildChild, context }) => {
  const surface = useA2uiSurface();
  const raw: (string | ResolvedChildRef)[] = Array.isArray(props.children) ? props.children : [];
  // The resolved children name render nodes, not components: the payload's own ids, in the same order, give each one's type.
  const declared: unknown = context.componentModel.properties.children;
  const items = raw.map((c, i) => {
    const id = Array.isArray(declared) && typeof declared[i] === "string" ? declared[i] : typeof c === "string" ? c : c.id;
    const key = typeof c === "string" ? `${c}#${i}` : `${c.id}@${c.basePath}`;
    const node = <Fragment key={key}>{typeof c === "string" ? buildChild(c) : buildChild(c.id, c.basePath)}</Fragment>;
    const type = surface?.componentsModel.get(id)?.type ?? "";
    return { type, node };
  });

  const hasMain = items.some((item) => PAGE_MAIN.has(item.type));
  const segments: { kind: "direct" | "deck"; nodes: ReactNode[] }[] = [];
  for (const item of items) {
    if (PAGE_DIRECT.has(item.type)) {
      segments.push({ kind: "direct", nodes: [item.node] });
    } else {
      const prev = segments[segments.length - 1];
      if (prev && prev.kind === "deck") prev.nodes.push(item.node);
      else segments.push({ kind: "deck", nodes: [item.node] });
    }
  }
  let lastDeck = -1;
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i]!.kind === "deck") {
      lastDeck = i;
      break;
    }
  }

  return (
    <View title={String(props.title ?? "")} sub={props.sub ? String(props.sub) : undefined} ruled={props.ruled} actions={props.actions ? <>{members(props.actions, buildChild)}</> : undefined}>
      {segments.map((seg, i) =>
        seg.kind === "direct" ? (
          <Fragment key={i}>{seg.nodes}</Fragment>
        ) : (
          <div key={i} className={!hasMain && i === lastDeck ? styles.pageBody : styles.pageSection}>
            {seg.nodes}
          </div>
        ),
      )}
    </View>
  );
});

export const PluginAction = createComponentImplementation(ActionApi, ({ props }) => {
  const { emit } = usePage();
  const press = () => emit(props.name, props.context);
  const icon = props.icon ? <PluginIcon icon={props.icon as IconSpec} size={props.iconOnly ? 15 : 13} className={props.spinning ? styles.spinning : undefined} /> : null;
  if (props.marks && props.marks.length > 0) {
    // A labelled key with the marks it covers before the label, each ringed in the key's own fill.
    return (
      <Button variant={props.variant} title={props.title} disabled={props.disabled} data-action={props.name} onClick={press}>
        <span className={styles.marks} aria-hidden>
          {props.marks.map((m, i) => (
            <span key={i} className={styles.markChip}>
              <Mark mark={m as MarkSpec} />
            </span>
          ))}
        </span>
        {props.label}
      </Button>
    );
  }
  if (props.iconOnly) {
    return (
      <IconButton title={props.title ?? props.label} disabled={props.disabled} data-action={props.name} onClick={press}>
        {icon}
      </IconButton>
    );
  }
  return (
    <Button variant={props.variant} title={props.title} disabled={props.disabled} data-action={props.name} onClick={press}>
      {icon}
      {props.label}
    </Button>
  );
});

export const PluginNotice = createComponentImplementation(NoticeApi, ({ props }) => {
  const { emit } = usePage();
  return (
    <div className={styles.notice} role="status">
      <TriangleAlert size={14} className={styles.noticeIcon} />
      <span className={styles.noticeText}>{props.text}</span>
      {props.actionLabel && props.name && (
        <Button disabled={props.busy} onClick={() => emit(props.name!, props.context)}>
          {props.actionLabel}
        </Button>
      )}
    </div>
  );
});

export const PluginSplit = createComponentImplementation(SplitApi, ({ props, buildChild }) => {
  const list = members(props.children, buildChild);
  return (
    <div className={styles.split}>
      <div className={styles.list} data-list={props.listName}>
        {list.length === 0 ? <EmptyState>{props.empty ?? ""}</EmptyState> : list}
        {props.note && (
          <div className={styles.cap}>
            <Note>{props.note}</Note>
          </div>
        )}
      </div>
      {props.aside && buildChild(props.aside)}
    </div>
  );
});

export const PluginSectionHeader = createComponentImplementation(SectionHeaderApi, ({ props }) => (
  <div className={styles.header}>
    <i className={styles.headerDot} style={{ background: props.color ?? undefined }} />
    <span className={styles.headerTitle}>{props.title}</span>
    <span className={styles.headerCount}>{props.count}</span>
    <span className={styles.headerRule} />
  </div>
));
