import type { Meta, StoryObj } from "@storybook/react-vite";

import { phoneWords as t } from "../../l10n.ts";
import { Notice } from "./Notice.tsx";

const meta = { title: "Phone/Notice", component: Notice, args: { title: t.revokedTitle, words: t.revoked, mark: "revoked" } } satisfies Meta<typeof Notice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Revoked: Story = {};
export const Unpaired: Story = { args: { title: t.pairTitle, words: t.unpaired, mark: "unpaired" } };
