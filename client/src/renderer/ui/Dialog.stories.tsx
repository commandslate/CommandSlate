import type { Meta, StoryObj } from "@storybook/react-vite";
import { Expand, Plus, Shrink } from "lucide-react";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { Checkbox } from "./Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "./Dialog.tsx";
import { DiffBlock } from "./DiffBlock.tsx";
import { Field } from "./Field.tsx";
import { IconButton } from "./IconButton.tsx";
import { Refusal } from "./Text.tsx";

const SAMPLE_DIFF = `@@ -1,6 +1,8 @@
 import { readFile } from "node:fs/promises";
-const DEFAULTS = { retries: 3 };
+const DEFAULTS = { retries: 5, verbose: false };
+
+/** Read once at start. */
 export async function loadSettings(path: string) {
   const text = await readFile(path, "utf8");
-  return JSON.parse(text);
+  return { ...DEFAULTS, ...JSON.parse(text) };
 }
`;

/** The dialog that closes a thread, as the thread list opens it. */
function CloseThreadContent(props: { onClose: () => void }) {
  const [destroy, setDestroy] = useState(false);
  return (
    <>
      <DialogBody>{l10n.closeThreadLead}</DialogBody>
      <DialogBody>{destroy ? l10n.closeThreadDeleted : l10n.closeThreadKept}</DialogBody>
      <Checkbox checked={destroy} onChange={setDestroy} data-action="destroy-history">
        {l10n.closeThreadDestroyHistory}
      </Checkbox>
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="danger" data-action="confirm" onClick={props.onClose}>
          {destroy ? l10n.closeThreadAndDelete : l10n.closeThreadConfirm}
        </Button>
      </DialogActions>
    </>
  );
}

const meta = {
  title: "UI/Dialog",
  component: Dialog,
  parameters: { layout: "fullscreen" },
  args: { title: l10n.closeThreadTitle("Sample thread"), onClose: fn(), children: null },
  argTypes: {
    title: { control: "text" },
    wide: { control: "boolean" },
    full: { control: "boolean" },
    children: { control: false },
    actions: { control: false },
  },
  render: (args) => (
    <Dialog {...args}>
      <CloseThreadContent onClose={args.onClose} />
    </Dialog>
  ),
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** DialogBody under the title, DialogActions at the foot. */
export const Default: Story = {};

/** Escape and a click on the scrim both close it. */
export const ClosesOnEscape: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = within(canvasElement).getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("checkbox"));
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** A text field and a refusal under it, as a rename or a merge pick does. */
export const WithFieldAndRefusal: Story = {
  args: { title: l10n.threadMergePickTitle("main") },
  render: (args) => (
    <Dialog {...args}>
      <Field autoFocus defaultValue="feature/sample" aria-label={l10n.threadMergePickBase} />
      <Refusal>feature/sample is not a branch of this repo.</Refusal>
      <DialogActions>
        <Button onClick={args.onClose}>{l10n.cancel}</Button>
        <Button variant="primary">{l10n.threadMergePickMerge(1)}</Button>
      </DialogActions>
    </Dialog>
  ),
};

/** Something at the far right of the title's row. */
export const WithHeaderAction: Story = {
  args: {
    title: l10n.agents.titleCount(0),
    actions: (
      <Button variant="primary">
        <Plus size={14} /> {l10n.agents.create}
      </Button>
    ),
  },
  render: (args) => (
    <Dialog {...args}>
      <DialogBody>{l10n.agents.empty}</DialogBody>
    </Dialog>
  ),
};

/** Room for a diff; it sits higher on the window. */
export const Wide: Story = {
  args: { title: l10n.threadViewChanges, wide: true },
  render: (args) => (
    <Dialog {...args}>
      <DiffBlock diff={SAMPLE_DIFF} />
      <DialogActions>
        <Button onClick={args.onClose}>{l10n.close}</Button>
      </DialogActions>
    </Dialog>
  ),
};

/** Nearly the whole window, switched from wide by its header button. */
export const Full: Story = {
  args: { title: l10n.subAgentsTitle(2), wide: true, full: true },
  render: function Render(args) {
    const [full, setFull] = useState(args.full ?? false);
    const label = full ? l10n.subAgentsExitFullScreen : l10n.subAgentsFullScreen;
    return (
      <Dialog
        {...args}
        full={full}
        actions={
          <IconButton title={label} aria-label={label} onClick={() => setFull(!full)}>
            {full ? <Shrink size={14} /> : <Expand size={14} />}
          </IconButton>
        }
      >
        <DialogBody>{l10n.subAgentsNone}</DialogBody>
      </Dialog>
    );
  },
};

/** A body longer than the dialog: the dialog grows with it. */
export const LongBody: Story = {
  args: { title: l10n.prefs.thirdPartyNotices },
  render: (args) => (
    <Dialog {...args}>
      {Array.from({ length: 6 }, (_, i) => (
        <DialogBody key={i}>
          sample-package-{i + 1} 1.{i}.0. MIT licence. Permission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in the software
          without restriction.
        </DialogBody>
      ))}
      <DialogActions>
        <Button onClick={args.onClose}>{l10n.close}</Button>
      </DialogActions>
    </Dialog>
  ),
};

/** A long title wraps rather than pushing the header's action out. */
export const LongTitle: Story = {
  args: {
    title: l10n.closeThreadTitle("A sample thread whose title is long enough to need a second line in the dialog"),
    actions: (
      <IconButton title={l10n.subAgentsFullScreen} aria-label={l10n.subAgentsFullScreen}>
        <Expand size={14} />
      </IconButton>
    ),
  },
};
