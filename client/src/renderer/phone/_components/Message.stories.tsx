import type { Meta, StoryObj } from "@storybook/react-vite";

import { Message } from "./Message.tsx";

const base = { id: "m", seq: 1, at: 0 };
const meta = { title: "Phone/Message", component: Message, args: { message: { ...base, kind: "assistant", text: "Done. The loop was in `session.ts`:\n\n- the cookie outlived the session\n- each redirect set it again\n\n| Case | Before | After |\n|---|---|---|\n| Expired | loop | sign in |" } } } satisfies Meta<typeof Message>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Reply: Story = {};
/** HTML in a reply is text, and a picture is its words. */
export const Untrusted: Story = { args: { message: { ...base, kind: "assistant", text: "<img src=x onerror=alert(1)> ![a picture](https://example.com/x.png) [a link](javascript:alert(1))" } } };
export const Mine: Story = { args: { message: { ...base, kind: "user", text: "Fix the redirect loop" } } };
export const Step: Story = { args: { message: { ...base, kind: "tool", text: "Ran a command", tool: "Bash", detail: "npm test -- session", result: "12 passed", resolvedAt: 1 } } };
export const FailedStep: Story = { args: { message: { ...base, kind: "tool", text: "Ran a command", tool: "Bash", detail: "npm run lint", result: "2 errors", resultIsError: true, resolvedAt: 1 } } };
