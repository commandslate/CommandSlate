// The deck catalog's layout components: Row, Column, List, Card, Tabs and
// Modal. A Row shrinks its children rather than overflowing the deck's
// narrowest group; a vertical List is a Column in the panel's own scroll,
// and a horizontal one scrolls across.
import { createComponentImplementation } from "@a2ui/react";
import { CardApi, ColumnApi, ListApi, ModalApi, RowApi, TabsApi, type ResolvedChildRef } from "@a2ui/web_core/v1_0";
import { X } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Layout.module.scss";

type BuildChild = (id: string, basePath?: string) => ReactNode;

/** A child list's members, each built at its own data path; a template's are keyed by theirs. */
export function members(children: unknown, buildChild: BuildChild): ReactNode[] {
  if (!Array.isArray(children)) return [];
  return children.map((c: string | ResolvedChildRef, i) =>
    typeof c === "string" ? <Fragment key={`${c}#${i}`}>{buildChild(c)}</Fragment> : <Fragment key={`${c.id}@${c.basePath}`}>{buildChild(c.id, c.basePath)}</Fragment>,
  );
}

const JUSTIFY: Record<string, string> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  spaceBetween: "space-between",
  spaceAround: "space-around",
  spaceEvenly: "space-evenly",
  stretch: "flex-start",
};
const ALIGN: Record<string, string> = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" };

function Flex(props: {
  across: boolean;
  scroll?: boolean;
  justify?: string;
  align?: string;
  weight?: unknown;
  accessibilityRef?: (element: Element | null) => void;
  children: ReactNode;
}) {
  return (
    <div
      ref={props.accessibilityRef}
      className={cx(styles.flex, props.across ? styles.row : styles.column, props.scroll && styles.scroll, props.justify === "stretch" && styles.stretch)}
      style={{
        justifyContent: JUSTIFY[props.justify ?? "start"],
        alignItems: ALIGN[props.align ?? "stretch"],
        // A column stretches its fields but leaves a Button its own width; centre and end still place it (Inputs.module.scss).
        ["--deck-button-align" as string]: !props.across && (props.align ?? "stretch") === "stretch" ? "flex-start" : "auto",
        ...weightStyle(props.weight),
      }}
    >
      {props.children}
    </div>
  );
}

export const PluginRow = createComponentImplementation(RowApi, ({ props, buildChild, accessibilityRef }) => (
  <Flex across justify={props.justify} align={props.align} weight={props.weight} accessibilityRef={accessibilityRef}>
    {members(props.children, buildChild)}
  </Flex>
));

export const PluginColumn = createComponentImplementation(ColumnApi, ({ props, buildChild, accessibilityRef }) => (
  <Flex across={false} justify={props.justify} align={props.align} weight={props.weight} accessibilityRef={accessibilityRef}>
    {members(props.children, buildChild)}
  </Flex>
));

export const PluginList = createComponentImplementation(ListApi, ({ props, buildChild, accessibilityRef }) => {
  const across = props.direction === "horizontal";
  return (
    <Flex across={across} scroll={across} align={props.align} weight={props.weight} accessibilityRef={accessibilityRef}>
      {members(props.children, buildChild)}
    </Flex>
  );
});

export const PluginCard = createComponentImplementation(CardApi, ({ props, buildChild, accessibilityRef }) => (
  <div ref={accessibilityRef} className={styles.card} style={weightStyle(props.weight)}>
    {typeof props.child === "string" && buildChild(props.child)}
  </div>
));

type Tab = { title: string; child: string | null };

function Tabs(props: { tabs: Tab[]; buildChild: BuildChild; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const [selected, setSelected] = useState(0);
  const at = Math.min(selected, props.tabs.length - 1);
  const child = props.tabs[at]?.child;
  return (
    <div ref={props.accessibilityRef} className={styles.tabs} style={weightStyle(props.weight)}>
      <div className={styles.tabStrip} role="tablist">
        {props.tabs.map((tab, i) => (
          <Button key={i} role="tab" aria-selected={i === at} variant={i === at ? "subtle" : "quiet"} onClick={() => setSelected(i)}>
            {tab.title}
          </Button>
        ))}
      </div>
      {child && <div role="tabpanel">{props.buildChild(child)}</div>}
    </div>
  );
}

export const PluginTabs = createComponentImplementation(TabsApi, ({ props, buildChild, accessibilityRef }) => {
  const tabs: Tab[] = (Array.isArray(props.tabs) ? props.tabs : []).map((t) => ({
    title: typeof t?.title === "string" ? t.title : String(t?.title ?? ""),
    child: typeof t?.child === "string" ? t.child : null,
  }));
  if (tabs.length === 0) return null;
  return <Tabs tabs={tabs} buildChild={buildChild} weight={props.weight} accessibilityRef={accessibilityRef} />;
});

/**
 * The trigger in place; a press on it opens the content in a dialog over the
 * window. The dialog is a portal out of the deck's box but stays in the
 * panel's React tree, so its inputs still write to the plugin's data model.
 */
function Modal(props: { trigger: string; content: string | null; buildChild: BuildChild; weight: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={styles.trigger} style={weightStyle(props.weight)} onClick={() => props.content && setOpen(true)}>
        {props.buildChild(props.trigger)}
      </div>
      {open &&
        props.content &&
        createPortal(
          <Dialog
            title=""
            onClose={() => setOpen(false)}
            actions={
              <IconButton title={l10n.close} data-action="plugin-modal-close" onClick={() => setOpen(false)}>
                <X size={16} />
              </IconButton>
            }
          >
            <div className={styles.sheet}>{props.buildChild(props.content)}</div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}

export const PluginModal = createComponentImplementation(ModalApi, ({ props, buildChild }) => {
  if (typeof props.trigger !== "string") return null;
  return <Modal trigger={props.trigger} content={typeof props.content === "string" ? props.content : null} buildChild={buildChild} weight={props.weight} />;
});
