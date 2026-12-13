import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { Stats } from "../../../engine/wire.ts";
import { diagnostics, type DiagnosticEntry } from "../../diagnostics/diagnostics.ts";
import { DiagnosticsSection } from "./DiagnosticsSection.tsx";

type Sample = { area: string; message: string; error?: string; context?: Record<string, string> };

const SAMPLES: Sample[] = [
  { area: "git", message: "Could not read the status of acme-api", error: "fatal: not a git repository (or any of the parent directories): .git", context: { repo: "~/Workspaces/acme/acme-api" } },
  { area: "terminal", message: "A terminal session ended unexpectedly", context: { session: "s-41", exitCode: "137" } },
  { area: "engine", message: "Lost the engine", error: "socket closed" },
  { area: "git", message: "Fetch from origin timed out", context: { remote: "origin", seconds: "30" } },
  { area: "voice", message: "Kokoro probe failed" },
];

/**
 * The log is the app's one module ring, kept between stories; each story
 * empties it and records its own entries before it mounts.
 */
function logOnly(samples: Sample[]): void {
  (diagnostics as unknown as { ring: DiagnosticEntry[] }).ring = [];
  for (const s of [...samples].reverse()) diagnostics.record(s.area, s.message, { error: s.error, context: s.context });
}

const STATS: Stats = {
  pid: 48213,
  uptimeMs: 3_600_000,
  isolates: [{ name: "main", p50Us: 400, p99Us: 2600, maxUs: 9100, samples: 1200 }],
  sessions: [
    { sessionId: "s-1", kind: "pty", bytesIn: 2048, bytesOut: 1_048_576, flushes: 40, ringBytes: 65_536, attached: 1, worker: 0 },
    { sessionId: "s-2", kind: "pipe", bytesIn: 512, bytesOut: 204_800, flushes: 12, ringBytes: 16_384, attached: 1, worker: 1 },
  ],
  connections: [],
};

const meta = {
  title: "Settings/DiagnosticsSection",
  component: DiagnosticsSection,
  decorators: [settingsColumn],
  beforeEach: () => logOnly(SAMPLES),
  parameters: mocked({ store: { status: SETTINGS_STATUS }, bridge: { ask: { stats: () => ({ type: "stats", ...STATS }) } } }),
} satisfies Meta<typeof DiagnosticsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Recent failures newest first, the area filter, and the engine's measurements. */
export const Default: Story = {};

/** One entry opened to its error and context. */
export const EntryOpen: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: SAMPLES[0]!.message }));
  },
};

/** Nothing recorded; Copy is inert. */
export const Empty: Story = { beforeEach: () => logOnly([]) };

/** One area only, so there is no filter. */
export const OneArea: Story = { beforeEach: () => logOnly(SAMPLES.filter((s) => s.area === "git")) };

/** Identical failures held back show their count. */
export const HeldBack: Story = {
  beforeEach: () => {
    logOnly([]);
    diagnostics.record("git", "Fetch from origin timed out", { context: { remote: "origin" } }, 14);
  },
};

/** A message too long for its row is clipped until opened. */
export const LongMessage: Story = {
  beforeEach: () => logOnly([{ area: "git", message: `Could not apply the stash on ${"feature/very-long-branch-name-".repeat(6)}end`, error: "conflict" }]),
};

/** The engine has not answered for its measurements. */
export const NoEngineStats: Story = { parameters: mocked({ bridge: { ask: { stats: () => undefined } } }) };
