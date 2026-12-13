import type { Meta, StoryObj } from "@storybook/react-vite";
import { useCallback, useRef } from "react";
import { fn, userEvent } from "storybook/test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { FindBar } from "./FindBar.tsx";

const TRANSCRIPT = [
  "Why does the API return 429 for signed-in users?",
  "The limiter keys on the client IP, so everyone behind the office proxy shares one bucket of 60 requests a minute.",
  "Key the limiter on the account for signed-in requests, and keep the IP for visitors.",
  "Done: signed-in requests now use the account's limit of 600 a minute; visitors keep the IP limit.",
];

const MESSAGES: ChatMessage[] = TRANSCRIPT.map((text, i) => ({ id: `m${i}`, seq: i, kind: i % 2 ? "assistant" : "user", text, at: i }));

/** The bar over the chat it searches, as Chat lays them out. */
function Searched(props: { onClose: () => void }) {
  const chat = useRef<HTMLDivElement>(null);
  // Every line is drawn, so the one a hit names is already in view.
  const reveal = useCallback(async (id: string) => {
    const el = chat.current?.querySelector<HTMLElement>(`[data-id="${id}"]`);
    return el ? { el, ids: [id] } : null;
  }, []);
  return (
    <div ref={chat} style={{ position: "relative", height: 420, border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-md)", padding: "56px 24px 24px" }}>
      <FindBar within={chat} messages={MESSAGES} reveal={reveal} onClose={props.onClose} />
      {MESSAGES.map((m) => (
        <p key={m.id} data-id={m.id}>
          {m.text}
        </p>
      ))}
    </div>
  );
}

const meta = {
  title: "Chat/FindBar",
  // The bar searches the element it is given, so the story gives it one.
  component: Searched,
  args: { onClose: fn() },
} satisfies Meta<typeof Searched>;

export default meta;
type Story = StoryObj<typeof meta>;

const typed = (query: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.type(canvasElement.querySelector('[data-action="find"]')!, query);
};

/** Open and empty, the caret in it. */
export const Empty: Story = {};

/** Every match marked, the first one current. */
export const Matches: Story = { play: typed("limit") };

/** Enter goes to the next match. */
export const SecondMatch: Story = { play: typed("limit{Enter}") };

/** Nothing matches: the arrows hold. */
export const NoMatch: Story = { play: typed("throttle") };
