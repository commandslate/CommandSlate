import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { ATTEMPT_BRIEF, ATTEMPT_CLAUDE, ATTEMPT_CODEX, ATTEMPT_GROUP, ATTEMPT_ROWS_WORKING, ATTEMPT_SONNET, attemptsStore, compareAsks } from "../../../.storybook/samples/attempts.tsx";
import { CompareAttempts } from "./CompareAttempts.tsx";

/**
 * A task's Overview (try1): what was asked, then its attempts side by side, each with where
 * it stands, its change, checks and cost, its agent's last word and its
 * files, the ones no other attempt touched called out. Marks say only what
 * sets an attempt apart. Keep this one keeps it and archives the rest.
 */
const meta = {
  title: "Attempts/CompareAttempts",
  component: CompareAttempts,
  args: { group: ATTEMPT_GROUP },
  parameters: mocked({ store: () => attemptsStore(), bridge: { ask: compareAsks } }),
} satisfies Meta<typeof CompareAttempts>;

export default meta;
type Story = StoryObj<typeof meta>;

const column = (id: string) => document.querySelector<HTMLElement>(`[data-attempt="${id}"]`)!;

/** Every attempt stopped: Opus has passing checks, Codex is the smallest change but failing, Sonnet left work uncommitted. Codex reports no price, so none is called cheapest. */
export const Settled: Story = {
  play: async () => {
    await waitFor(() => expect(column(ATTEMPT_CLAUDE.id)).toBeTruthy());
    await waitFor(() => expect(document.querySelector('[data-message="user"]')?.textContent).toContain(ATTEMPT_BRIEF));
    // Its files are read through git: Opus alone touched the theme hook.
    await waitFor(() => expect(column(ATTEMPT_CLAUDE.id).querySelector('[data-only][title^="src/theme/useTheme.ts"]')).toBeTruthy());
    await expect(column(ATTEMPT_CLAUDE.id).querySelector('[data-mark="checksPass"]')).toBeTruthy();
    await expect(column(ATTEMPT_CODEX.id).querySelector('[data-mark="smallest"]')).toBeTruthy();
    // A file every attempt changed is not called out.
    await expect(column(ATTEMPT_SONNET.id).querySelector("[data-only]")).toBeNull();
    await expect(within(column(ATTEMPT_CODEX.id)).getByText("Failing")).toBeTruthy();
    await expect(document.querySelector('[data-mark="cheapest"]')).toBeNull();
  },
};

/** Two attempts still at work: keeping the third asks first, since it would stop them. */
export const StillWorking: Story = {
  parameters: mocked({ store: () => attemptsStore(ATTEMPT_ROWS_WORKING), bridge: { ask: compareAsks } }),
};
