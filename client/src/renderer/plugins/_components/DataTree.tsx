// The deck catalog's Tree: nested items that open and close, walked with the
// keyboard as a tree is (up and down, right to open or step in, left to close
// or step out, Home and End, Enter or Space to choose). Choosing writes the
// node's id to the bound value and sends the action, read in that node's place.
import { createComponentImplementation } from "@a2ui/react";
import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { TreeApi } from "../_lib/dataViewApis.ts";
import { branchIds, treeOf, visibleNodes, type TreeNode } from "../_lib/dataViews.ts";
import { pluginIcon } from "../_lib/icons.ts";
import { isHeldPress, useLatest } from "../_lib/latest.ts";
import { boundPath, sendScoped } from "../_lib/scopedAction.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./DataViews.module.scss";

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** A node's icon, when it names one the app has. */
const iconOf = (node: TreeNode) => (node.icon === undefined ? null : pluginIcon(node.icon));

export const PluginTree =createComponentImplementation(TreeApi, ({ props, context, accessibilityRef }) => {
  const roots = useMemo(() => treeOf(props.items), [props.items]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(props.expandAll ? branchIds(roots) : []));
  const raw = context.componentModel.properties;
  const bound = boundPath(raw.value) !== null;
  const [picked, setPicked] = useState<string | null>(null);
  const selected = bound ? text(props.value) || null : picked;
  const nodes = visibleNodes(roots, open);
  const [focus, setFocus] = useState<string | null>(null);
  const focused = nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.id === selected) ?? nodes[0];
  const refs = useRef(new Map<string, HTMLElement>());
  const moved = useRef(false);
  // What is open and which node the reader is on, as of the last key: keys
  // sent faster than the tree redraws walk on from where the last one left.
  const openNow = useLatest(open);
  const focusNow = useLatest(focused?.id ?? null);

  // Focus follows the reader's node before the next key is sent.
  useLayoutEffect(() => {
    if (!moved.current || !focused) return;
    moved.current = false;
    refs.current.get(focused.id)?.focus();
  });

  const toggle = (node: TreeNode, to?: boolean) => {
    const next = new Set(openNow.current);
    if (to ?? !next.has(node.id)) next.add(node.id);
    else next.delete(node.id);
    openNow.current = next;
    setOpen(next);
  };

  const goTo = (node: TreeNode | undefined | null) => {
    if (!node) return;
    moved.current = true;
    focusNow.current = node.id;
    setFocus(node.id);
  };

  const choose = (node: TreeNode) => {
    goTo(node);
    if (bound) props.setValue(node.id);
    else setPicked(node.id);
    void sendScoped(context, raw.action, raw.items, node.path, { id: node.id });
  };

  // One handler for the whole tree, acting on the reader's node whichever item the key reaches.
  const onKey = (e: KeyboardEvent) => {
    if (isHeldPress(e)) {
      e.preventDefault();
      return;
    }
    const nodes = visibleNodes(roots, openNow.current);
    const node = nodes.find((n) => n.id === focusNow.current) ?? nodes[0];
    if (!node) return;
    const at = nodes.indexOf(node);
    const isOpen = openNow.current.has(node.id);
    switch (e.key) {
      case "ArrowDown":
        goTo(nodes[at + 1]);
        break;
      case "ArrowUp":
        goTo(nodes[at - 1]);
        break;
      case "ArrowRight":
        if (node.children.length === 0) return;
        if (isOpen) goTo(node.children[0]);
        else toggle(node, true);
        break;
      case "ArrowLeft":
        if (isOpen && node.children.length > 0) toggle(node, false);
        else goTo(node.parent);
        break;
      case "Home":
        goTo(nodes[0]);
        break;
      case "End":
        goTo(nodes[nodes.length - 1]);
        break;
      case "Enter":
      case " ":
        choose(node);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const label = text(props.label);
  return (
    <div ref={accessibilityRef} className={styles.tree} style={weightStyle(props.weight)}>
      {nodes.length === 0 ? (
        <p className={styles.empty}>{l10n.dataViews.noItems}</p>
      ) : (
        <ul role="tree" aria-label={label || l10n.dataViews.tree} className={styles.treeList} onKeyDown={onKey}>
          {nodes.map((node) => {
            const branch = node.children.length > 0;
            const siblings = node.parent ? node.parent.children : roots;
            const Icon = iconOf(node);
            // A node without an icon keeps the slot when a sibling has one, so their labels line up.
            const slot = !Icon && siblings.some((s) => iconOf(s) !== null);
            return (
              <li
                key={node.id}
                ref={(el) => {
                  if (el) refs.current.set(node.id, el);
                  else refs.current.delete(node.id);
                }}
                role="treeitem"
                aria-level={node.depth + 1}
                aria-setsize={siblings.length}
                aria-posinset={siblings.indexOf(node) + 1}
                aria-expanded={branch ? open.has(node.id) : undefined}
                aria-selected={node.id === selected}
                tabIndex={node === focused ? 0 : -1}
                className={cx(styles.treeItem, node.id === selected && styles.selectedRow)}
                style={{ paddingInlineStart: `calc(${node.depth} * var(--cs-space-lg) + var(--cs-space-xs))` }}
                onFocus={() => {
                  // Focus a key has just sent elsewhere wins over the item it is leaving.
                  if (moved.current) return;
                  focusNow.current = node.id;
                  setFocus(node.id);
                }}
                onClick={() => choose(node)}
              >
                <span
                  className={cx(styles.twist, branch && open.has(node.id) && styles.twistOpen)}
                  aria-hidden
                  onClick={(e) => {
                    if (!branch) return;
                    e.stopPropagation();
                    goTo(node);
                    toggle(node);
                  }}
                >
                  {branch && <ChevronRight size={14} />}
                </span>
                {Icon && <Icon size={14} aria-hidden className={styles.nodeIcon} />}
                {slot && <span className={styles.iconSlot} aria-hidden />}
                <span className={styles.nodeLabel}>{node.label}</span>
                {node.caption && <span className={styles.caption}>{node.caption}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
