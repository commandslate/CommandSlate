import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../.storybook/mocks/index.ts";
import {
  answered,
  appSettingsAsks,
  SAMPLE_PROVIDERS,
  SAMPLE_WORKSPACE,
  SETTINGS_STATUS,
  workspaceSettingsAsks,
} from "../../../.storybook/mocks/settingsEngine.tsx";
import { diagnostics } from "../diagnostics/diagnostics.ts";
import { l10n } from "../l10n.ts";
import { Settings } from "./Settings.tsx";

/** The page a story opens on, as the menu bar asks for one. */
const on = (settingsPage: string): Story => ({ parameters: mocked({ store: { settingsPage } }) });

const search = (query: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.type(within(canvasElement).getByPlaceholderText(l10n.settingsSearch), query);
};

const meta = {
  title: "Settings/Settings",
  component: Settings,
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: {
        status: SETTINGS_STATUS,
        machine: SAMPLE_MACHINE,
        workspaceDir: SAMPLE_WORKSPACE,
        providers: SAMPLE_PROVIDERS,
        settings: {},
        settingsOpen: true,
        settingsPage: "general",
      },
      bridge: {
        ask: {
          ...appSettingsAsks,
          ...workspaceSettingsAsks({}, { thread_namer_prompt: "Name this thread in three to six words.", pr_text_prompt: "Write the pull request from the diff. Lead with why." }),
          toolApprovals: () => ({ type: "toolApprovals", tools: ["Bash(npm test:*)"] }),
          folderTrust: () => ({ type: "folderTrust", entries: [{ path: "/Users/sample/Workspaces/acme/acme-api", trusted: true, source: "commandslate" }], failures: [] }),
          stats: () => ({ type: "stats", pid: 48213, uptimeMs: 60_000, isolates: [], sessions: [], connections: [] }),
        },
      },
    }),
  },
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The bar, the rail in its sections, and General; pick any category in the rail. */
export const General: Story = {};

export const Sidebar: Story = on("sidebar");

/** Where a thread's Edit row layout lands: Sidebar at Thread rows, its editor open. A link saved with the old page's id lands there too. */
export const EditRowLayout: Story = on("sidebar#threadRows");
export const Notifications: Story = on("notifications");
export const Chat: Story = on("chat");
export const Terminal: Story = on("terminal");
export const Keyboard: Story = on("keyboard");
export const Voice: Story = on("voice");

/** A page with some of the space's settings says so beside its heading; their groups carry the tag too. */
export const Agents: Story = on("agents");
export const Git: Story = on("git");
export const LocalModels: Story = on("localModels");
export const Providers: Story = on("providers");
export const Connections: Story = on("connections");
export const Plugins: Story = on("plugins");
export const Privacy: Story = on("privacy");
export const About: Story = on("about");

/** A part of a page asked for by name opens the page scrolled to it. */
export const DeepLinkToPart: Story = on("privacy#diagnostics");

/** A page id from before the categories merged lands where its settings went: Plugins, in Connections. */
export const RetiredPageId: Story = on("plugins");

/** Settings changed from their defaults: each row has its dot and Reset, and Reset section is live. */
export const Changed: Story = {
  parameters: mocked({ store: { settingsPage: "terminal", settings: { terminalFontSize: 16, terminalCursorStyle: "bar", agentRunIdleMinutes: 0 } } }),
};

/** Reset section asks first, saying what it puts back. */
export const ResetSectionConfirm: Story = {
  parameters: mocked({ store: { settingsPage: "terminal", settings: { terminalFontSize: 16 } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.settingsResetSection }));
  },
};

/** Problems recorded since Diagnostics was last open: the Privacy & Diagnostics entry counts them. */
export const DiagnosticsBadge: Story = {
  beforeEach: () => {
    diagnostics.markSeen();
    diagnostics.record("git", "Could not read the status of acme-api");
    diagnostics.record("terminal", "A terminal session ended unexpectedly");
    diagnostics.record("engine", "Lost the engine");
  },
};

/** Searching narrows the rail to the categories that match, and the page shows the rows that answer, with their controls, under each category. */
export const Search: Story = { play: search("microphone") };

/** A search answered in several categories: each one's rows under its own heading. */
export const SearchAcrossCategories: Story = { play: search("worktree") };

/** A search answered by a setting folded under Advanced: the fold opens to show it. */
export const SearchFindsAdvanced: Story = { play: search("sync") };

/** A search that matches nothing. */
export const SearchNoMatch: Story = { play: search("spreadsheet") };

/** In the light theme. */
export const Light: Story = { globals: { theme: "light" }, parameters: mocked({ store: { settings: { themeMode: "light" } } }) };
