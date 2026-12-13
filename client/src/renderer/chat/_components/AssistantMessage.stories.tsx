import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent } from "storybook/test";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { AssistantMessage } from "./AssistantMessage.tsx";

const REPLY = [
  "The session now refreshes its token before it runs out, and an expired one sends people back to the login page.",
  "",
  "- `refresh` asks for a **fresh** token and throws `SessionExpired` when there is none.",
  "- The login page reads `reason=expired` and says why they are there.",
  "",
  "```ts",
  "if (!token) throw new SessionExpired(session.id);",
  "```",
  "",
  "Both test files pass. Want me to add a test for the redirect too?",
].join("\n");

const meta = {
  title: "Chat/AssistantMessage",
  component: AssistantMessage,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("assistant", REPLY), streaming: false },
  argTypes: { streaming: { control: "boolean" } },
} satisfies Meta<typeof AssistantMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished reply: markdown across the column, its copy, listen and time under it on hover. */
export const Default: Story = {};

/** Still arriving: no actions until it is whole. */
export const Streaming: Story = { args: { message: message("assistant", "The session now refreshes its token before it runs out, and an expired one"), streaming: true } };

/** A right click in its code block: Copy Code, then copy the reply as text or markdown, or read it aloud. */
export const MenuOnCode: Story = {
  play: ({ canvasElement }) => {
    const code = canvasElement.querySelector<HTMLElement>("pre");
    if (code) fireEvent.contextMenu(code, { clientX: code.getBoundingClientRect().left + 40, clientY: code.getBoundingClientRect().bottom });
  },
};

export const Short: Story ={ args: { message: message("assistant", "Done. Both tests pass.") } };

/** A long unbroken word and a wide table, which scroll inside the reply rather than the chat. */
export const Overflow: Story = {
  args: {
    message: message(
      "assistant",
      [
        "The build reads `NEXT_PUBLIC_ANALYTICS_ENDPOINT_FOR_THE_STAGING_ENVIRONMENT_THAT_NOBODY_USES_ANYMORE` at start.",
        "",
        "| Origin | Allowed | Since | Owner | Notes |",
        "| --- | --- | --- | --- | --- |",
        "| https://app.example.com | yes | 2024 | web | production |",
        "| https://staging.example.com | yes | 2025 | web | the staging site, rebuilt nightly from main |",
        "| https://preview.example.com | new | today | web | preview deployments for every merge request |",
      ].join("\n"),
    ),
  },
};
