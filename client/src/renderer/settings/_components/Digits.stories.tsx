import type { Meta, StoryObj } from "@storybook/react-vite";

import { Digits } from "./Digits.tsx";

/** The six digits a pairing has two screens compare. */
const meta = { title: "Settings/Digits", component: Digits } satisfies Meta<typeof Digits>;
export default meta;

export const Six: StoryObj<typeof meta> = { args: { value: "042917" } };
