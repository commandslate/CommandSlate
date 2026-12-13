// What a plugin asks the operator through the app's own dialogs, one at a
// time: a confirmation, the Start thread dialog with the plugin's brief, a
// plugin's form dialog (cs.ui.dialog) or one line asked (cs.ui.prompt).
// Each resolves the plugin's call with the operator's answer; a plugin that
// stops has its own settled, cancelled (settleHost).
import { useSyncExternalStore } from "react";

export type HostPrompt =
  | { kind: "confirm"; plugin: string; title: string; body: string; confirm: string }
  | {
      kind: "startThread";
      plugin: string;
      pluginId: string;
      heading: string;
      title: string;
      subtitle?: string;
      brief: string;
      rememberKey?: string;
      /** The repos to start with, by folder name or path, over the ones [rememberKey] went to last. */
      repos?: string[];
      /** The brief is asked of the plugin (its `cs.handle(name)`) as the dialog opens; [brief] stands in when it cannot answer. */
      briefRequest?: { name: string; args: unknown };
      briefPlaceholder?: string;
    }
  | DialogPrompt
  | { kind: "prompt"; plugin: string; pluginId: string; title: string; label: string; placeholder?: string; value: string; multiline: boolean };

/** How wide a plugin's dialog is: the app's dialog, its wide one, or nearly the window. */
export type DialogSize = "small" | "medium" | "large";

/**
 * A plugin's form (`cs.ui.dialog`): its body is the plugin's surface
 * [surface], drawn with the page catalog. Resolves with `{ action, data }`.
 */
export type DialogPrompt = {
  kind: "dialog";
  plugin: string;
  pluginId: string;
  surface: string;
  title: string;
  submitLabel?: string;
  cancelLabel?: string;
  size: DialogSize;
  /** More buttons in the foot, between Cancel and Submit, each closing it with its name. */
  actions: { name: string; label: string }[];
  /** The plugin's `cs.handle` name asked before a submit closes it. */
  validate?: string;
};

/** The answer a plugin's dialog resolves with. */
export type DialogResult = { action: string; data: Record<string, unknown> };

type Pending = { prompt: HostPrompt; resolve: (answer: unknown) => void };

let queue: Pending[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Shows [prompt] after any already up; resolves with true or false for a confirmation, the new thread's id or null for a start. */
export function askHost(prompt: HostPrompt): Promise<unknown> {
  return new Promise((resolve) => {
    queue = [...queue, { prompt, resolve }];
    changed();
  });
}

/** Answers, with [value], every prompt up or waiting that [match] picks; how many there were. */
export function settleHost(match: (prompt: HostPrompt) => boolean, value: (prompt: HostPrompt) => unknown): number {
  const going = queue.filter((p) => match(p.prompt));
  if (going.length === 0) return 0;
  queue = queue.filter((p) => !going.includes(p));
  for (const p of going) p.resolve(value(p.prompt));
  changed();
  return going.length;
}

/** The prompt on screen, with its answer. */
export function useHostPrompt(): { prompt: HostPrompt; answer: (value: unknown) => void } | null {
  const first = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => queue[0],
  );
  if (!first) return null;
  return {
    prompt: first.prompt,
    answer: (value) => {
      queue = queue.filter((p) => p !== first);
      first.resolve(value);
      changed();
    },
  };
}
