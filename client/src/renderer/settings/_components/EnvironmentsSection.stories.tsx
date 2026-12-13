import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { LanStatusReply } from "../../../engine/wire.ts";
import type { EnvironmentStatus, NearbyEnvironment } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { EnvironmentsSection } from "./EnvironmentsSection.tsx";

const t = l10n.environments;

const FINGERPRINT = "3f:9a:c1:07:5e:b2:44:d8:6a:10:9c:e3:7b:28:f5:61:0d:94:a7:3c:be:52:18:6f:e0:4b:d3:79:25:8a:c6:1e";

const LAPTOP: EnvironmentStatus = {
  id: "env-laptop",
  name: "Linux Laptop",
  deviceId: "dev-1",
  pinnedCert: "ab".repeat(32),
  routes: [{ kind: "lan", host: "192.168.1.20", port: 47221 }],
  state: "ready",
  engineVersion: "0.4.8",
};

const STUDIO: EnvironmentStatus = { ...LAPTOP, id: "env-studio", name: "Studio Mac", deviceId: "dev-2", routes: [{ kind: "lan", host: "192.168.1.31", port: 47221 }], state: "offline", why: "could not reach 192.168.1.31:47221" };

const found = (hostName: string, host: string, over: Partial<NearbyEnvironment> = {}): NearbyEnvironment => ({ hostName, host, port: 47221, fingerprint: host.replaceAll(".", "").padEnd(64, "0"), pairing: true, alreadyPaired: false, ...over });

/** This computer's own sharing, as the engine answers `lanStatus`. */
const sharing = (over: Partial<LanStatusReply> = {}): LanStatusReply => ({
  type: "lanStatus",
  enabled: true,
  listening: true,
  port: 47221,
  addresses: ["192.168.1.12"],
  fingerprint: FINGERPRINT,
  hostName: "Sample MacBook",
  reposRoot: "/Users/sample/CommandSlate/repos",
  activeConnections: 0,
  devices: [],
  ...over,
});

const NOT_SHARING = sharing({ enabled: false, listening: false, port: undefined, addresses: [] });

/** A target added over SSH, away from this network, reached through `ssh -W`. */
const GPU_BOX: EnvironmentStatus = { ...LAPTOP, id: "env-gpu", name: "GPU Box", deviceId: "dev-3", routes: [{ kind: "ssh", destination: "me@gpu-box", port: 47221 }] };

/**
 * Settings > Environments, both halves: this computer's targets (found
 * nearby, added by code or over SSH), and this computer as a target for others.
 */
const meta = {
  title: "Settings/EnvironmentsSection",
  component: EnvironmentsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [], settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: false }) },
    },
  }),
} satisfies Meta<typeof EnvironmentsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing paired, nothing found on the network, and this computer not shared. */
export const Default: Story = {};

/** What the network answered: one ready to pair, one that has not opened pairing, one already paired. */
export const NearbyComputers: Story = {
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [LAPTOP, STUDIO], settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING },
      methods: {
        nearbyEnvironments: async () => [found("Spare ThinkPad", "192.168.1.44"), found("Build Server", "192.168.1.50", { pairing: false }), found("Linux Laptop", "192.168.1.20", { pairing: false, alreadyPaired: true })],
        loginItem: async () => ({ supported: true, on: false }),
      },
    },
  }),
};

const pairing = (confirm: "pending" | "refused") =>
  mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [], settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING },
      methods: {
        nearbyEnvironments: async () => [found("Spare ThinkPad", "192.168.1.44")],
        beginNearbyPairing: async () => ({ ok: true as const, pairingId: "np-1", digits: "867816", hostName: "Spare ThinkPad", expiresAt: Date.now() + 120_000 }),
        // Pending: the other computer's operator has not answered yet.
        confirmNearbyPairing: () => (confirm === "pending" ? new Promise<never>(() => {}) : Promise.resolve({ ok: false as const, reason: "pairing was refused on that computer", code: "pairingInvalid" })),
        loginItem: async () => ({ supported: true, on: false }),
      },
    },
  });

const pressPair = async (canvasElement: HTMLElement) => {
  const row = await waitFor(() => {
    const el = canvasElement.querySelector<HTMLElement>('[data-nearby="192.168.1.44"]');
    if (!el) throw new Error("nearby list not in yet");
    return el;
  });
  await userEvent.click(within(row).getByRole("button", { name: t.pairAction }));
};

/** Pair pressed: the six digits to compare with the other computer's screen. Nothing is stored yet. */
export const MatchingDigits: Story = {
  parameters: pairing("pending"),
  play: async ({ canvasElement }) => pressPair(canvasElement),
};

/** They match pressed: waiting for Approve on the other computer. */
export const WaitingForApproval: Story = {
  parameters: pairing("pending"),
  play: async ({ canvasElement }) => {
    await pressPair(canvasElement);
    await userEvent.click(await within(canvasElement).findByRole("button", { name: t.nearbyMatch }));
  },
};

/** The other computer's operator said no: the list is back, with why. */
export const RefusedThere: Story = {
  parameters: pairing("refused"),
  play: async ({ canvasElement }) => {
    await pressPair(canvasElement);
    await userEvent.click(await within(canvasElement).findByRole("button", { name: t.nearbyMatch }));
  },
};

/** This computer shared, with two computers paired to it. */
export const SharingThisComputer: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        lanStatus: () =>
          sharing({
            activeConnections: 1,
            devices: [
              { id: "dev-a", name: "Work MacBook", pairedAt: "2026-12-08T09:12:00Z", lastSeenAt: new Date(Date.now() - 4 * 60_000).toISOString() },
              { id: "dev-b", name: "Old iMac", pairedAt: "2026-11-02T17:40:00Z" },
            ],
          }),
      },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: true }) },
    },
  }),
};

/** Open pairing pressed here and a nearby computer asking: its digits, to approve only if they match. */
export const AComputerAsksToPair: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        lanStatus: () => sharing({ pairingOpenUntil: Date.now() + 4 * 60_000, pairingRequest: { requestId: "pr-1", deviceName: "Work MacBook", code: "867816", expiresAt: Date.now() + 100_000 } }),
      },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: true }) },
    },
  }),
};

export const BothThemes: Story = { ...NearbyComputers, globals: { theme: "side-by-side" } };

/** macOS keeping the app off the local network: the banner that asks, and the empty list that says why. */
export const LocalNetworkBlocked: Story = {
  parameters: mocked({
    bridge: {
      ask: { lanStatus: () => NOT_SHARING },
      methods: { localNetworkAccess: async () => "blocked" as const, nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: false }) },
    },
  }),
};

/** Allow pressed and macOS still says no: System Settings is the only place left to change it. */
export const LocalNetworkStillBlocked: Story = {
  ...LocalNetworkBlocked,
  play: async ({ canvasElement }) => {
    const allow = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>("[data-action='lan-allow']");
      if (!el) throw new Error("banner not in yet");
      return el;
    });
    await userEvent.click(allow);
    await within(canvasElement).findByRole("button", { name: t.lanAccessOpenSettings });
  },
};

/** Open pairing pressed here: the window open, its countdown, and the code to send. */
export const PairingWindowOpen: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        lanStatus: () => sharing({ pairingOpenUntil: Date.now() + 5 * 60_000 }),
        lanCreatePairingCode: () => ({ type: "lanPairingCode", code: "csp1.c2FtcGxlLXBhaXJpbmctY29kZQ", host: "192.168.1.20", port: 41000, fingerprint: "sha256:sample", hostName: "studio-mac", expiresAt: Date.now() + 5 * 60_000 }),
      },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: true }) },
    },
  }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: t.generateCode }));
    await within(canvasElement).findByText(t.pairingOpenHeading);
  },
};

const ssh = (addSshTarget: () => Promise<{ ok: false; reason: string }>) =>
  mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [LAPTOP, GPU_BOX], settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING },
      methods: { nearbyEnvironments: async () => [], sshHosts: async () => ["gpu-box", "build-server", "thinkpad"], addSshTarget, loginItem: async () => ({ supported: true, on: false }) },
    },
  });

const addOverSsh = async (canvasElement: HTMLElement) => {
  const field = await waitFor(() => {
    const el = canvasElement.querySelector<HTMLInputElement>("[data-field='ssh-destination']");
    if (!el) throw new Error("SSH form not in yet");
    return el;
  });
  await userEvent.type(field, "me@build-server");
  await userEvent.click(within(canvasElement).getByRole("button", { name: t.sshAdd }));
};

/** Targets reached two ways, one over SSH, and the form for adding another (its hosts from ~/.ssh/config). */
export const SshTargets: Story = { parameters: ssh(() => new Promise<never>(() => {})) };

/** Add target pressed: the steps it goes through on the target, the current one turning. */
export const SshAdding: Story = {
  parameters: ssh(() => new Promise<never>(() => {})),
  play: async ({ canvasElement }) => {
    await addOverSsh(canvasElement);
    await waitFor(
      () => {
        if (!canvasElement.querySelector("[data-ssh-progress]")) throw new Error("no steps yet");
      },
      { timeout: 5000 },
    );
  },
};

/** The target was reached, and CommandSlate is not on it: the form is back, with what to do. */
export const SshRefused: Story = {
  parameters: ssh(async () => ({
    ok: false,
    reason: "CommandSlate is not installed on me@build-server. Install it there (the .deb or AppImage on Linux, the app on a Mac) and open it once, then try again.",
  })),
  play: async ({ canvasElement }) => {
    await addOverSsh(canvasElement);
    await within(canvasElement).findByText(/is not installed on me@build-server/);
  },
};

/** A space whose Run on picks the paired laptop: it shows there until the operator says otherwise. */
export const SpaceShownOnPicked: Story = {
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [LAPTOP], workspaceDir: SAMPLE_WORKSPACE, spaceEnvironmentDefaults: { [SAMPLE_WORKSPACE]: LAPTOP.id }, settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING, ...workspaceSettingsAsks() },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: false }) },
    },
  }),
};

/** The same space switched off: kept off the laptop's list until a thread of it runs there; the row has its dot and Reset. */
export const SpaceHidden: Story = {
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, environments: [LAPTOP], workspaceDir: SAMPLE_WORKSPACE, spaceEnvironmentDefaults: { [SAMPLE_WORKSPACE]: LAPTOP.id }, settings: {} },
    bridge: {
      ask: { lanStatus: () => NOT_SHARING, ...workspaceSettingsAsks({ show_on_paired_computers: false }) },
      methods: { nearbyEnvironments: async () => [], loginItem: async () => ({ supported: true, on: false }) },
    },
  }),
};
