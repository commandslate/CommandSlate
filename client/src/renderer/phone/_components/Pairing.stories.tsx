import type { Meta, StoryObj } from "@storybook/react-vite";

import { Pairing } from "./Pairing.tsx";

/** With no computer to ask, a story shows a pairing that cannot be reached. */
const meta = { title: "Phone/Pairing", component: Pairing, args: { code: "sample", onPaired: () => {} } } satisfies Meta<typeof Pairing>;
export default meta;

export const Unreachable: StoryObj<typeof meta> = {};
