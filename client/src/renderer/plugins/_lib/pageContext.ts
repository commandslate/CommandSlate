// What a page catalog component knows of where it is drawn: the plugin and
// surface it belongs to, how it sends an action to the plugin's logic, and how
// it asks the logic for something and waits (cs.handle on the other side).
import { createContext, useContext } from "react";

export type PageContext = {
  plugin: string;
  /** The page's or deck widget's id. */
  surface: string;
  /** Sends `action` {name, context} to the plugin. */
  emit: (name: string, context?: Record<string, unknown>) => void;
  /** Asks the plugin's `cs.handle(name)`; rejects with its refusal (PluginRefused, with any code). */
  request: (name: string, args?: unknown) => Promise<unknown>;
};

const none: PageContext = {
  plugin: "",
  surface: "",
  emit: () => undefined,
  request: () => Promise.reject(new Error("not on a plugin's page")),
};

export const PageContextValue = createContext<PageContext>(none);

export const usePage = (): PageContext => useContext(PageContextValue);

/** [template] with each `{name}` put in from [vars]; a plugin's words are templates, since functions do not cross to the frame. */
export function fill(template: string | undefined, vars: Record<string, string | number> = {}): string {
  return (template ?? "").replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The word [key] of a component's `strings`, filled. */
export const wordsOf =
  (strings: Record<string, string> | undefined) =>
  (key: string, vars?: Record<string, string | number>): string =>
    fill(strings?.[key] ?? "", vars);
