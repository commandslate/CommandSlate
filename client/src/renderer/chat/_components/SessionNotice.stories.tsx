import type { Meta, StoryObj } from "@storybook/react-vite";

import { READY } from "../../../../.storybook/fixtures/accounts.ts";
import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import type { ChatNotice, ChatNoticeServer as NoticeServer } from "../../../engine/wire.ts";
import { ChatExtrasContext, NO_EXTRAS } from "../_lib/chatExtras.ts";
import { SessionNotice } from "./SessionNotice.tsx";

const signIn: AskHandler<"signInMcpServer"> = () => ({ type: "ok" });

const meta = {
  title: "Chat/SessionNotice",
  component: SessionNotice,
  decorators: [
    (Story) => (
      <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: "t-sample" }}>
        <div style={{ maxWidth: 760 }}>{Story()}</div>
      </ChatExtrasContext.Provider>
    ),
  ],
  args: { notice: { id: "workspace-tools", kind: "workspaceTools", state: "absent", source: "bundledExe", configPath: "/Users/sample/.commandslate/threads/mcp/t-sample.json" } },
  parameters: mocked({ store: { status: READY, workspaceDir: "/Users/sample/Developer/Workspaces/acme" }, bridge: { ask: { signInMcpServer: signIn } } }),
} satisfies Meta<typeof SessionNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

// ------------------------------------------------------------ CommandSlateMCP's tools

/** The agent started without the thread tools, which were set up for it. */
export const ToolsAbsent: Story = {};

/** No config to point at: the agent started without them. */
export const ToolsAbsentUnregistered: Story = { args: { notice: { id: "workspace-tools", kind: "workspaceTools", state: "absent", source: "bundledExe" } } };

/** CommandSlate found no tools server to set up. */
export const ToolsNotFound: Story = { args: { notice: { id: "workspace-tools", kind: "workspaceTools", state: "absent", source: "notFound" } } };

/** The tools server was set up and did not start. */
export const ToolsFailed: Story = { args: { notice: { id: "workspace-tools", kind: "workspaceTools", state: "failed", source: "bundledExe", reportedStatus: "failed" } } };

/** Failed with no word from the CLI. */
export const ToolsFailedSilently: Story = { args: { notice: { id: "workspace-tools", kind: "workspaceTools", state: "failed", source: "bundledExe" } } };

// ------------------------------------------------------------ MCP sign-in

const row = (name: string, label: string, more: Partial<NoticeServer> = {}): NoticeServer => ({ name, label, needsAuth: true, managed: true, canSignIn: true, ...more });
const mcp = (...servers: NoticeServer[]): ChatNotice => ({ id: "mcp-sign-in", kind: "mcpSignIn", servers });

const SENTRY = row("plugin:sentry:sentry", "Sentry");
const LINEAR = row("linear", "linear");
const BROKEN = row("postgres", "postgres", { needsAuth: false, canSignIn: false });

/** One server to sign in to: no header, just its row. */
export const SignInOne: Story = { args: { notice: mcp(SENTRY) } };

/** Several: the header counts what to do. */
export const SignInSeveral: Story = { args: { notice: mcp(SENTRY, LINEAR) } };

/** One to sign in to and one not working: the note says where its settings are. */
export const SignInAndBroken: Story = { args: { notice: mcp(SENTRY, BROKEN) } };

/** Set up in the operator's own Claude config: listed, no button. */
export const SetUpElsewhere: Story = { args: { notice: mcp(row("claude.ai Gmail", "claude.ai Gmail", { managed: false, canSignIn: false }), BROKEN) } };

/** Opening the browser. */
export const Opening: Story = { args: { notice: mcp({ ...SENTRY, signIn: { phase: "opening" } }, LINEAR) } };

/** Waiting for the browser: Start over stays. */
export const WaitingForBrowser: Story = {
  args: { notice: mcp({ ...SENTRY, signIn: { phase: "waiting", message: "Finish signing in to Sentry in your browser." } }, LINEAR) },
};

/** It did not work: Try again. */
export const Failed: Story = { args: { notice: mcp({ ...SENTRY, signIn: { phase: "failed", message: "Timed out waiting for your browser. Try again." } }) } };

/** It cannot sign in from here: no button. */
export const Unavailable: Story = { args: { notice: mcp({ ...SENTRY, signIn: { phase: "unavailable", message: "Sentry cannot be signed in from here." } }) } };

/** Unavailable with another way that works. */
export const UnavailableWithAlternative: Story = {
  args: { notice: mcp({ ...row("plugin:figma:figma", "Figma"), signIn: { phase: "unavailable", message: "This one cannot sign in through your browser.", alternative: "figmaDesktop" } }) },
};

/** One signed in, one still to go. */
export const OneConnected: Story = { args: { notice: mcp({ ...SENTRY, signIn: { phase: "connected" } }, LINEAR) } };

/** All signed in: one quiet line. */
export const AllConnected: Story = { args: { notice: mcp({ ...SENTRY, signIn: { phase: "connected" } }, { ...LINEAR, signIn: { phase: "connected" } }) } };
