// Play functions that drive a story the way a person would.
import type { StoryContext } from "@storybook/react-vite";
import { waitFor } from "storybook/test";

/** How long a play waits for its target: a mocked engine's answer, or a row that measures itself before it draws its tools. */
const WAIT_MS = 5000;

/**
 * Clicks the first element in the story that matches [selector], so a row
 * opens or a menu drops. It waits for the element, since a story fed by a
 * mocked engine draws it only once the answer is in.
 */
export const clickFirst = (selector: string) => click(selector, (context) => context.canvasElement);

/** [clickFirst] anywhere on the page: menus and dialogs are drawn on <body>, outside the story's root. */
export const clickInPage = (selector: string) => click(selector, (context) => context.canvasElement.ownerDocument);

type Context = Pick<StoryContext, "canvasElement" | "userEvent">;

function click(selector: string, within: (context: Context) => ParentNode) {
  return async (context: Context): Promise<void> => {
    const target = await waitFor(() => {
      const found = within(context).querySelector(selector);
      if (!found) throw new Error(`Nothing matches ${selector}`);
      return found;
    }, { timeout: WAIT_MS });
    await context.userEvent.click(target);
  };
}
