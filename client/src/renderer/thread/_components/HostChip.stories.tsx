import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { EnvironmentStatus } from "../../../shared/bridge.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { BOARD } from "../../../../.storybook/mocks/sampleBoard.ts";
import { HostAwayNote, HostChip } from "./HostChip.tsx";

const LAPTOP: EnvironmentStatus = {
  id: "env-air",
  name: "MacBook Air",
  deviceId: "dev-1",
  pinnedCert: "ab".repeat(32),
  routes: [{ kind: "lan", host: "192.168.1.24", port: 47221 }],
  state: "ready",
  engineVersion: "0.4.12",
  lastConnectedAt: Date.now() - 3 * 60 * 60 * 1000,
};
const HOSTS = { "t-rate": { environmentId: LAPTOP.id, workspaceDir: "/Users/sample/Library/Application Support/commandslate/workspaces/acme-1", hostName: LAPTOP.name } };
// As MacBook Air has the thread: its clones there, and a worktree of one of them.
const THERE = "/Users/sample/CommandSlate/repos/acme";
const THREADS = (BOARD.threads ?? []).map((th) =>
  th.id === "t-rate"
    ? {
        ...th,
        environmentId: LAPTOP.id,
        folders: [`${THERE}/acme-api`, `${THERE}/acme-web`],
        worktrees: [{ folder: `${THERE}/acme-api`.toLowerCase(), path: "/Users/sample/.cs/wt/a1b2c3d", branch: "cs/rate-limiting", provenance: "created" as const }],
      }
    : th,
);
const on = (env: EnvironmentStatus) => mocked({ store: { ...BOARD, threads: THREADS, environments: [env], remoteThreadHosts: HOSTS } });

const open = () => {
  const chip = document.querySelector<HTMLButtonElement>('[data-action="host-chip"]');
  return chip ? userEvent.click(chip) : Promise.resolve();
};

/** The chip and the note over the composer, as a remote thread's bar has them. */
function Bar(props: { threadId: string }) {
  return (
    <div style={{ width: 560, display: "flex", flexDirection: "column", gap: 8 }}>
      <HostAwayNote threadId={props.threadId} />
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--cs-text-small)", color: "var(--cs-text-secondary)" }}>
        <HostChip threadId={props.threadId} />
      </div>
    </div>
  );
}

const meta = {
  title: "Thread/HostChip",
  component: Bar,
  parameters: on(LAPTOP),
  args: { threadId: "t-rate" },
  // Under the composer, where the menu opens upward.
  decorators: [
    (Story) => (
      <div style={{ height: 360, display: "flex", alignItems: "flex-end" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Bar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Online: the computer's name beside the repos. */
export const Online: Story = {};

/** Opened: where it is reached, its version, and and where its repos are there, home shown as ~. */
export const OnlineOpen: Story = { play: open };

/** Out of reach: the chip says so, and a note over the composer offers Reconnect. */
export const Offline: Story = { parameters: on({ ...LAPTOP, state: "offline" }) };

export const OfflineOpen: Story = { ...Offline, play: open };

/** Its certificate changed: the reason is shown, in the danger colour. */
export const CertificateChanged: Story = {
  parameters: on({ ...LAPTOP, state: "cert_mismatch", why: "MacBook Air presented a different certificate. Pair it again if you reinstalled it." }),
  play: open,
};

/** A local thread has no computer to name: nothing is drawn. */
export const LocalThread: Story = { args: { threadId: "t-local" } };

/** Both ends move threads (tmove1): the menu offers Move to this computer. */
const MOVES = { ...BOARD, threads: THREADS, status: BOARD.status && { ...BOARD.status, capabilities: [...(BOARD.status.capabilities ?? []), "tmove1"] }, remoteThreadHosts: HOSTS };
export const MoveHere: Story = { parameters: mocked({ store: { ...MOVES, environments: [{ ...LAPTOP, capabilities: ["tmove1"] }] } }), play: open };

/** Moving to this computer: the chip says so until it is here. */
export const MovingHere: Story = { parameters: mocked({ store: { ...MOVES, environments: [{ ...LAPTOP, capabilities: ["tmove1"] }], threadMoves: { "t-rate": { to: "local" } } } }) };

/** A thread of this computer's, with a paired computer to go to: the chip shows, as the way to move it there. */
export const LocalThreadCanMove: Story = {
  args: { threadId: "t-docs" },
  parameters: mocked({ store: { ...MOVES, remoteThreadHosts: {}, environments: [{ ...LAPTOP, capabilities: ["tmove1"] }] } }),
  play: open,
};
