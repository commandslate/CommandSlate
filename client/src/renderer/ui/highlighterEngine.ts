// lowlight with highlight.js's common languages, a chunk of its own:
// highlighter.ts fetches it the first time code is coloured.
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { common, createLowlight } from "lowlight";
import type { ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

const lowlight = createLowlight(common);

/** [text] highlighted as [language], as rehype-highlight would; null for a language it does not know. */
export function highlight(language: string, text: string): ReactNode | null {
  if (!lowlight.registered(language)) return null;
  try {
    return toJsxRuntime(lowlight.highlight(language, text), { Fragment, jsx, jsxs });
  } catch {
    return null;
  }
}
