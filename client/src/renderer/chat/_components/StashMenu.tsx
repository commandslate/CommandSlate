// The prompts set aside, hung off a button in the composer: each folds open
// to its whole text and what it carries, and goes back into this box or away.
import { CornerDownLeft, StickyNote, Trash2 } from "lucide-react";
import { useState } from "react";

import type { StashedPrompt } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { since } from "../../lib/time.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu } from "../../ui/Menu.tsx";
import { Note } from "../../ui/Text.tsx";
import type { Quote } from "../_lib/quotes.ts";
import styles from "./StashMenu.module.scss";

export function StashMenu(props: {
  prompts: readonly StashedPrompt[];
  /** The box holds something to set aside. */
  canStash: boolean;
  /** The shortcut that sets it aside, as a person reads it. */
  chord: string;
  /** Why this box cannot take a prompt back whole; null when it can. */
  refuses: (prompt: StashedPrompt) => string | null;
  onStash: () => void;
  onRestore: (prompt: StashedPrompt) => void;
  onRemove: (prompt: StashedPrompt) => Promise<unknown>;
  /** Opens the list each time it changes. */
  openRequests: number;
  /** The button sits at its row's start, so the list opens towards the end. */
  atStart?: boolean;
}) {
  const { prompts } = props;
  const [removing, setRemoving] = useState<StashedPrompt | null>(null);
  return (
    <>
      <Menu
        up
        right={!props.atStart}
        bare
        openRequests={props.openRequests}
        trigger={(open, toggle) => (
          <button className={styles.trigger} title={l10n.stash.menu(prompts.length)} aria-haspopup="dialog" aria-expanded={open} data-action="stash-menu" onClick={toggle}>
            <StickyNote size={16} />
            {prompts.length > 0 && <span className={styles.count}>{prompts.length}</span>}
          </button>
        )}
      >
        {(close) => (
          <div className={styles.panel} data-panel="stash">
            <div className={styles.head}>
              <span className={styles.title}>{l10n.stash.title}</span>
              <Button variant="subtle" disabled={!props.canStash} data-action="stash-draft" onClick={() => (close(), props.onStash())}>
                {l10n.stash.setAside(props.chord)}
              </Button>
            </div>
            {prompts.length === 0 && <Note>{l10n.stash.none}</Note>}
            <ul className={styles.list}>
              {prompts.map((prompt) => {
                const why = props.refuses(prompt);
                const { unit, count } = since(prompt.at);
                const quotes = prompt.quotes as Quote[];
                return (
                  <li key={prompt.id} className={styles.prompt} data-stashed={prompt.id}>
                    <details className={styles.fold}>
                      <summary className={styles.summary} title={l10n.stash.preview}>
                        <span className={styles.line}>{prompt.text.trim() || l10n.stash.noWords}</span>
                        <span className={styles.facts}>{l10n.stash.facts(l10n.stash.when(unit, count), prompt.from, prompt.files.length, quotes.length, prompt.refs.length)}</span>
                      </summary>
                      <div className={styles.whole} data-part="stash-preview">
                        {prompt.text}
                        {quotes.map((quote, i) => (
                          <blockquote key={i} className={styles.quote}>
                            {quote.text}
                          </blockquote>
                        ))}
                        {[...prompt.refs.map((ref) => ref.title), ...prompt.files.map((file) => (prompt.missing?.includes(file) ? l10n.stash.fileGone(leaf(file)) : leaf(file)))].map((name, i) => (
                          <div key={i} className={styles.carried}>
                            {name}
                          </div>
                        ))}
                      </div>
                    </details>
                    <IconButton
                      title={why ?? (props.canStash ? l10n.stash.swap : l10n.stash.restore)}
                      disabled={why !== null}
                      data-action="stash-restore"
                      onClick={() => (close(), props.onRestore(prompt))}
                    >
                      <CornerDownLeft size={14} />
                    </IconButton>
                    <IconButton title={l10n.stash.remove} data-action="stash-remove" onClick={() => (close(), setRemoving(prompt))}>
                      <Trash2 size={14} />
                    </IconButton>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Menu>
      {removing && (
        <Confirm danger autoFocus title={l10n.stash.removeTitle} body={l10n.stash.removeBody} action={l10n.stash.remove} onConfirm={() => props.onRemove(removing)} onClose={() => setRemoving(null)} />
      )}
    </>
  );
}
