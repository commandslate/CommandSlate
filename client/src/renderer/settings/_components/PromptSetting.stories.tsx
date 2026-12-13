import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { PromptSetting } from "./PromptSetting.tsx";

/** A stand-in for the engine's built-in thread-namer prompt. */
const BUILT_IN = [
  "Name this thread in three to six words.",
  "Say what the work is, not how it went. Use the words the operator used.",
  "No quotes, no trailing full stop, no emoji.",
].join("\n");

const OWN = "Name the thread after the ticket it is for, then the change, e.g. ACME-42 retry on timeout.";

const meta = {
  title: "Settings/PromptSetting",
  component: PromptSetting,
  decorators: [settingsColumn],
  args: {
    name: l10n.settingsThreadNamerTitle,
    about: l10n.settingsThreadNamerSubtitle,
    customNote: l10n.settingsThreadNamerCustom,
    stored: "",
    builtIn: BUILT_IN,
    disabled: false,
    setting: "thread_namer_prompt",
    onSave: fn(),
  },
  argTypes: {
    stored: { control: "text" },
    builtIn: { control: "text" },
    disabled: { control: "boolean" },
  },
} satisfies Meta<typeof PromptSetting>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Untouched: the box shows the built-in prompt and no reset. */
export const BuiltIn: Story = {};

/** The operator's own prompt: the note and Reset sit under it. */
export const Custom: Story = { args: { stored: OWN } };

/** Inert while the workspace's settings are still being read. */
export const Disabled: Story = { args: { disabled: true } };

/** Disabled with an own prompt: the box is inert and offers no reset. */
export const DisabledCustom: Story = { args: { stored: OWN, disabled: true } };

/** No built-in prompt from the engine yet. */
export const Empty: Story = { args: { builtIn: "" } };

/** A long prompt scrolls inside the box. */
export const LongPrompt: Story = { args: { stored: Array.from({ length: 24 }, (_, i) => `${i + 1}. ${OWN}`).join("\n") } };

/** The pull request prompt, the page's other one. */
export const PullRequestText: Story = {
  args: {
    name: l10n.settingsPrTextTitle,
    about: l10n.settingsPrTextSubtitle,
    customNote: l10n.settingsPrTextCustom,
    setting: "pr_text_prompt",
    builtIn: "Write the pull request's title and body from the diff. Lead with why.",
  },
};

/** Typing an own prompt then leaving the box saves it, and Reset brings the built-in back. */
export const EditAndReset: Story = {
  render: function Render(args) {
    const [stored, setStored] = useState(args.stored);
    return (
      <PromptSetting
        {...args}
        stored={stored}
        onSave={(value) => {
          args.onSave(value);
          setStored(value ?? "");
        }}
      />
    );
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const box = canvas.getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, OWN);
    await userEvent.tab();
    await expect(args.onSave).toHaveBeenCalledWith(OWN);
    await userEvent.click(canvas.getByRole("button", { name: l10n.settingsPromptReset }));
    await expect(args.onSave).toHaveBeenLastCalledWith(null);
  },
};

/** Typing that rests for 600 ms saves without leaving the box. */
export const SavesWhenTypingRests: Story = {
  play: async ({ canvasElement, args }) => {
    const box = within(canvasElement).getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, OWN);
    await expect(args.onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(args.onSave).toHaveBeenCalledWith(OWN), { timeout: 2000 });
    await expect(box).toHaveFocus();
  },
};

/** Leaving the page saves what is still pending: here the box goes away while it holds the focus. */
export const SavesOnLeavingThePage: Story = {
  render: function Render(args) {
    const [shown, setShown] = useState(true);
    return (
      <>
        {/* Keeps the box focused, so the save comes from the page going, not from a blur. */}
        <button type="button" data-action="leave-page" onMouseDown={(e) => e.preventDefault()} onClick={() => setShown(false)}>
          Leave the page
        </button>
        {shown && <PromptSetting {...args} />}
      </>
    );
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const box = canvas.getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, OWN);
    await userEvent.click(canvas.getByRole("button", { name: "Leave the page" }));
    await expect(args.onSave).toHaveBeenCalledWith(OWN);
  },
};

/**
 * Inert while the workspace is read again, then seeded from what was read:
 * a prompt saved elsewhere meanwhile replaces the box's words.
 */
export const ReseededAfterARead: Story = {
  render: function Render(args) {
    const [disabled, setDisabled] = useState(false);
    const [stored, setStored] = useState(args.stored);
    return (
      <>
        <button
          type="button"
          data-action="read-again"
          onClick={() => {
            setDisabled(true);
            window.setTimeout(() => {
              setStored(OWN);
              setDisabled(false);
            }, 300);
          }}
        >
          Read the workspace again
        </button>
        <PromptSetting {...args} stored={stored} disabled={disabled} />
      </>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("textbox")).toHaveValue(BUILT_IN);
    await userEvent.click(canvas.getByRole("button", { name: "Read the workspace again" }));
    await waitFor(() => expect(canvas.getByRole("textbox")).toHaveValue(OWN));
    await expect(canvas.getByRole("textbox")).toBeEnabled();
  },
};
