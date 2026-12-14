import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../.storybook/mocks/index.ts";
import { READY } from "../../../.storybook/mocks/sampleBoard.ts";
import { rootFoldersReply, WORKSPACES_ROOT, workspacesRootReply } from "../../../.storybook/samples/hub.tsx";
import { PROVIDERS } from "../../../.storybook/samples/sidebar.tsx";
import { App } from "../App.tsx";
import { l10n } from "../l10n.ts";
import { PERMISSION_STEPS } from "../store.ts";

/**
 * The first run once permissions are settled: the whole window, laid out as
 * the board it becomes, with no space yet. New space opens over it; closing
 * that asks to make the default space.
 */
const meta = {
  title: "Onboarding/FirstRun",
  component: App,
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: {
        status: READY,
        machine: SAMPLE_MACHINE,
        permissions: { type: "permissions", steps: Object.fromEntries(PERMISSION_STEPS.map((s) => [s, "skipped"])), recommendedReposFolder: "/Users/sample/Developer", recommendedExists: true },
        workspaces: [],
        workspacesLoaded: true,
        workspaceDir: null,
        providers: PROVIDERS,
        sidebarOpen: true,
        settings: { themeMode: "dark" },
      },
      bridge: {
        ask: {
          workspacesRoot: () => workspacesRootReply(),
          rootFolders: (body) => rootFoldersReply(body.root ?? WORKSPACES_ROOT),
          providers: () => ({ type: "providers", providers: PROVIDERS }),
        },
      },
    }),
  },
  decorators: [
    (Story) => (
      <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A control by its data-action, once it is drawn (the page is fetched on first use, and dialogs portal to the body). */
const button = (action: string) => waitFor(() => document.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? Promise.reject(new Error(`no ${action} yet`)));
const cancelSetup = async () => {
  const cancel = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent?.trim() === l10n.cancel);
    if (!found) throw new Error("setup not open yet");
    return found;
  });
  await userEvent.click(cancel);
  await button("first-run-make");
};

/** Straight in: the board with no space, New space open over it. */
export const SetUpOpen: Story = {};

/** From code already here: a folder of repos picked, then named Acme, so the repos step lists its repos. */
export const AddingRepos: Story = {
  parameters: mocked({ bridge: { methods: { pickFolders: async () => [`${WORKSPACES_ROOT}/acme`] } } }),
  play: async () => {
    await userEvent.click(await button("space-from-folders"));
    const field = await waitFor(() => document.querySelector<HTMLInputElement>("[role=dialog] [data-field='project-name']") ?? Promise.reject(new Error("no field")));
    await userEvent.type(field, "Acme{Enter}");
  },
};

/** Setup closed: the question that says a default space will be made, and where. */
export const SetupClosed: Story = { play: cancelSetup };

/** Both closed: the empty board's two ways in, and what a space holds. */
export const EmptyBoard: Story = {
  play: async () => {
    await cancelSetup();
    await userEvent.keyboard("{Escape}");
  },
};

/** "Start without one" on the empty board asks the same question. */
export const StartWithoutOne: Story = {
  play: async () => {
    await cancelSetup();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(await button("first-run-skip"));
  },
};
