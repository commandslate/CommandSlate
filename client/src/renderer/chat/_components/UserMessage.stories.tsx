import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { brokenPicture, pictureStore, readSamplePicture, samplePicture } from "../../../../.storybook/samples/chatImages.ts";
import { hubStore } from "../../../../.storybook/samples/hub.tsx";
import { l10n } from "../../l10n.ts";

const words = l10n.chatImages;
import { withQuotes } from "../_lib/quotes.ts";
import { RewindContext } from "../_lib/rewind.ts";
import { UserMessage } from "./UserMessage.tsx";

const ASK = "Refresh the session token before it expires, and send people back to the login page with a note when it cannot be refreshed.";

/** A turn's text as the engine writes it, with its files on the trailing line. */
const withFiles = (text: string, files: string[]) => `${text} — Attached file(s): ${files.join(", ")}`;

const LOG = Array.from({ length: 40 }, (_, i) => `2026-11-27T14:${String(i).padStart(2, "0")}:00Z  INFO  session ${1000 + i} refreshed in ${20 + i}ms`).join("\n");

const meta = {
  title: "Chat/UserMessage",
  component: UserMessage,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("user", ASK) },
} satisfies Meta<typeof UserMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const OneWord: Story = { args: { message: message("user", "Thanks") } };

/** From an engine before pictures (img1): every attached file is a chip under the bubble. */
export const WithFiles: Story = {
  args: { message: message("user", withFiles("Why does the login page look like this?", ["/Users/sample/Desktop/login-expired.png", "/Users/sample/code/acme-web/app/login/page.tsx"])) },
};

/** Only files, no words: the chips alone. */
export const OnlyFiles: Story = { args: { message: message("user", `Attached file(s): /Users/sample/Desktop/screenshot.png, …/notes.md`) } };

/** Two threads referred to with `@`: a chip each under the bubble. The first is still in the space and opens; the second is gone. */
export const ReferringToThreads: Story = {
  args: {
    message: message("user", "Key the limiter the way these did.", {
      threadRefs: [
        { threadId: "t-1", title: "Rate limit the public API" },
        { threadId: "t-gone", title: "Throttle the webhooks" },
      ],
    }),
  },
  parameters: mocked({ store: hubStore() }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-thread-ref="t-1"] [data-action="open-thread-ref"]')).toBeInTheDocument();
    await expect(canvasElement.querySelector('[data-thread-ref="t-gone"] [data-gone]')).toBeInTheDocument();
  },
};

const pictureParams = mocked({ store: pictureStore, bridge: { ask: { readChatImage: readSamplePicture } } });

/** Pictures the engine named (img1): thumbnails under the bubble, the other files as chips under them. A click opens the lightbox. */
export const WithPictures: Story = {
  args: {
    message: message("user", withFiles("Why does the login page look like this?", ["…/login-expired.png", "…/login-ok.png", "…/page.tsx"]), {
      images: [samplePicture("login-expired.png", 12), samplePicture("login-ok.png", 140)],
    }),
  },
  parameters: pictureParams,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-state="ready"] img')).toHaveLength(2));
    await expect(canvas.getByText("page.tsx")).toBeVisible();
    await userEvent.click(canvasElement.querySelector('[data-image="login-ok.png"]')!);
    await waitFor(() => expect(within(document.body).getByText(words.position(2, 2))).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  },
};

/** One picture, no words: the wide preview alone. */
export const OnlyAPicture: Story = {
  args: { message: message("user", "Attached file(s): …/screenshot.png", { images: [samplePicture("screenshot.png", 260)] }) },
  parameters: pictureParams,
};

/** A picture removed since it was sent: the tile says so, beside one still there. */
export const PictureGone: Story = {
  args: {
    message: message("user", withFiles("Compare these two", ["…/before.png", "…/after.png"]), {
      images: [brokenPicture("before.png", "missing"), samplePicture("after.png", 90)],
    }),
  },
  parameters: pictureParams,
};

const QUOTED = withQuotes("Two things before you go on.", [
  { source: { kind: "reply" }, text: "We could cache the token in memory.\nIt is read on every request.", comment: "On disk, not in memory: the workers do not share it." },
  { source: { kind: "diff", path: "src/auth/session.ts", repo: "acme-web", from: 13, to: 14 }, text: "-  const token = await readToken(session.id);\n+  const token = await readToken(session.id, { fresh: true });\n+  if (!token) throw new SessionExpired(session.id);", comment: "" },
]);

/** A message sent with quotes: they are read back out of its text, so they show after a reload too. Each is a card under the bubble. */
export const WithQuotes: Story = {
  args: { message: message("user", QUOTED) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Two things before you go on.")).toBeVisible();
    await expect(canvasElement.querySelectorAll("[data-quote]")).toHaveLength(2);
    await expect(canvas.getByText("On disk, not in memory: the workers do not share it.")).toBeVisible();
    // The bubble holds the words alone.
    await expect(canvas.queryByText(/Quote from your reply/)).toBeNull();
  },
};

/** Quotes and their comments with nothing else said, and a file attached: the cards, then the file. */
export const OnlyQuotes: Story = {
  args: {
    message: message(
      "user",
      withFiles(withQuotes("", [{ source: { kind: "file", path: "src/auth/session.ts", from: 12, to: 12 }, text: "export async function refresh(session: Session): Promise<Session> {", comment: "Rename this to `renew`." }]), ["…/notes.md"]),
    ),
  },
};

/** A long paste folds after fourteen lines behind Show more. */
export const LongPaste: Story = { args: { message: message("user", `Here is the log from this morning:\n${LOG}`) } };

/** A word too long for the bubble. */
export const UnbrokenText: Story = { args: { message: message("user", "https://staging.example.com/login?next=%2Fsettings%2Faccount%2Fsessions%2Factive&reason=expired&from=email-campaign-november") } };

const rewinding = (working: boolean, plan: { handEdited?: string[]; commitsMade?: boolean } = {}) => ({
  working,
  stop: () => undefined,
  plan: async (turnId: string) => ({
    type: "rewindPlan" as const,
    turnId,
    available: true,
    files: 3,
    commitsMade: plan.commitsMade ?? false,
    commitCount: plan.commitsMade ? 2 : 0,
    commitsCounted: true,
    handEdited: plan.handEdited ?? [],
    repos: [{ name: "acme-web", files: 3, commitSubjects: [] }],
  }),
  run: async () => true,
});

/** Rewind sits in the line under the message where the chat keeps checkpoints: open it to see the three choices. */
export const Rewindable: Story = {
  args: { message: { ...message("user", ASK), turnId: "u-1", checkpoint: true } },
  decorators: [(Story) => <RewindContext.Provider value={rewinding(false)}>{Story()}</RewindContext.Provider>],
};

/** A message whose turn has no code checkpoint: only the conversation can be rewound. */
export const RewindConversationOnly: Story = {
  args: { message: { ...message("user", ASK), turnId: "u-1", checkpoint: false } },
  decorators: [(Story) => <RewindContext.Provider value={rewinding(false)}>{Story()}</RewindContext.Provider>],
};

/** While a turn runs the menu offers Stop instead. */
export const RewindWhileWorking: Story = {
  args: { message: { ...message("user", ASK), turnId: "u-1", checkpoint: true } },
  decorators: [(Story) => <RewindContext.Provider value={rewinding(true)}>{Story()}</RewindContext.Provider>],
};

/** A code rewind over files changed by hand, and commits made since, asks first. */
export const RewindAsksFirst: Story = {
  args: { message: { ...message("user", ASK), turnId: "u-1", checkpoint: true } },
  decorators: [(Story) => <RewindContext.Provider value={rewinding(false, { handEdited: ["src/auth/session.ts", "README.md"], commitsMade: true })}>{Story()}</RewindContext.Provider>],
};
