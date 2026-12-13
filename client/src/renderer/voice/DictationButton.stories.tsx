import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useMemo, useState } from "react";
import { fn, userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { l10n } from "../l10n.ts";
import { getState } from "../store.ts";
import { DictationButton, MicrophoneMenuButton } from "./DictationButton.tsx";
import { dictation, DictationSession, type DictationState } from "./dictation.ts";
import type { DictationFix } from "./problems.ts";

const v = l10n.voice;

/** Who holds the engine: no one, this field, or another field. */
type Holder = "none" | "this" | "other";

type Props = {
  /** The engine's state, put on it before the button first draws. */
  state: DictationState;
  holder: Holder;
  /** The engine's words for an error or why it is unavailable. */
  message?: string;
  /** What the popover offers for that. */
  fix?: DictationFix;
  /** A packaged app (reinstall) or a checkout (run the fetch script). */
  packaged?: boolean;
  /** How far the speech model has come down, 0 to 1. */
  downloadFraction: number;
  /** Why another field holds the engine. */
  ownerNote?: string;
  disabledReason?: string;
  onTranscript: (text: string) => void;
};

/**
 * There is no microphone or whisper.cpp here, so the stories put the app's
 * one dictation engine in the state they show rather than walk it there,
 * and put it back when they go. The Live stories walk it, through the
 * bridge's voice answers. While listening, a made-up level drives the meter.
 */
function Dictation(props: Props) {
  const session = useMemo(() => new DictationSession(), []);
  const put = () => {
    dictation.state = props.state;
    dictation.message = props.message ?? null;
    dictation.fix = props.fix ?? null;
    dictation.packaged = props.packaged ?? true;
    dictation.downloadFraction = props.downloadFraction;
    dictation.ownerNote = props.ownerNote ?? null;
    dictation.owner = props.holder === "this" ? session : props.holder === "other" ? {} : null;
  };
  // Before the first draw; the effect below puts it again once a button this one replaced has let the engine go.
  useState(put);
  useEffect(() => {
    if (props.state !== "recording") return;
    let tick = 0;
    const timer = window.setInterval(() => {
      tick++;
      const level = 0.35 + 0.35 * Math.sin(tick / 2) + 0.2 * Math.sin(tick * 1.7);
      for (const heard of dictation.levels) heard(Math.max(0, Math.min(1, level)));
    }, 90);
    return () => window.clearInterval(timer);
  }, [props.state]);
  // The engine is let go before the session, so releasing it finds nothing of its own to cancel.
  useEffect(() => {
    session.attach();
    put();
    return () => {
      dictation.owner = null;
      dictation.state = "idle";
      dictation.message = null;
      dictation.fix = null;
      dictation.ownerNote = null;
      session.release();
    };
    // Each pick in Controls mounts the button again, so this runs once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);
  return <DictationButton session={session} onTranscript={props.onTranscript} disabledReason={props.disabledReason} />;
}

const STATES: DictationState[] = ["idle", "starting", "downloadingModel", "recording", "transcribing", "error", "unavailable"];

const meta = {
  title: "Voice/DictationButton",
  component: Dictation,
  args: { state: "idle", holder: "none", downloadFraction: 0, onTranscript: fn() },
  argTypes: {
    state: { control: "select", options: STATES },
    holder: { control: "inline-radio", options: ["none", "this", "other"] },
    message: { control: "text" },
    fix: { control: "select", options: ["downloadModel", "installRuntime", "soundSettings", "privacySettings", "retry"] },
    packaged: { control: "boolean" },
    downloadFraction: { control: { type: "range", min: 0, max: 1, step: 0.01 } },
    ownerNote: { control: "text" },
    disabledReason: { control: "text" },
  },
  // A state picked in Controls is put on the engine as the button mounts, so each pick mounts it again.
  decorators: [
    (Story, context) => (
      <div key={JSON.stringify(context.args)} style={{ display: "flex", alignItems: "center", gap: 4, minHeight: 40 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Dictation>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Ready: the mic, its tooltip saying it transcribes on this machine. */
export const Idle: Story = {};

/** Opening the mic, or transcribing: a spinner in its place. */
export const Starting: Story = { args: { state: "starting", holder: "this" } };

/** The speech model coming down on first use, its progress in the tooltip. */
export const DownloadingModel: Story = { args: { state: "downloadingModel", holder: "this", downloadFraction: 0.42 } };

/** Recording: a filled pill with a live level meter, so a hot mic is never mistaken for the idle one. A click stops and transcribes. */
export const Listening: Story = { args: { state: "recording", holder: "this" } };

export const Transcribing: Story = { args: { state: "transcribing", holder: "this" } };

/** Opens the mic's popover, as a click on a mic with a problem does. */
const openProblem = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const mic = canvasElement.querySelector<HTMLButtonElement>('[data-action="dictate"]');
  if (mic) await userEvent.click(mic);
};

/** A take that failed: the retry mark, and a click opens why, with Retry. */
export const Failed: Story = { args: { state: "error", message: v.couldNotTranscribe("whisper-server /inference 500"), fix: "retry" }, play: openProblem };

/** The mic would not open: the popover offers the sound settings, and a retry. */
export const MicWouldNotOpen: Story = { args: { state: "error", message: v.couldNotOpenMicWhy("NotReadableError"), fix: "soundSettings" }, play: openProblem };

/** macOS refused the mic: the popover offers the privacy pane. */
export const MicRefusedMac: Story = { args: { state: "error", message: v.micDeniedMac, fix: "privacySettings" }, play: openProblem };

/** The model download failed: the popover offers it again. */
export const ModelDownloadFailed: Story = { args: { state: "error", message: v.couldNotDownloadModel("getaddrinfo ENOTFOUND huggingface.co"), fix: "downloadModel" }, play: openProblem };

/** No runtime in this install: the mic is off-looking but clickable, and says to reinstall. */
export const Unavailable: Story = { args: { state: "unavailable", message: v.runtimeMissingInstalled, fix: "installRuntime" }, play: openProblem };

/** No runtime staged in a dev checkout: the how-to names the script, with the command to copy. */
export const UnavailableInCheckout: Story = {
  args: { state: "unavailable", message: v.runtimeMissingCheckout("tool/fetch_whisper.sh"), fix: "installRuntime", packaged: false },
  play: async (context) => {
    await openProblem(context);
    const how = document.querySelector<HTMLButtonElement>('[data-fix-action="installRuntime"]');
    if (how) await userEvent.click(how);
  },
};

/** Another field holds the engine: this one is off. */
export const ActiveElsewhere: Story = { args: { holder: "other" } };

/** The field's owner turns dictation off, with its reason. */
export const DisabledByOwner: Story = { args: { disabledReason: l10n.searchNeedsThread } };

/** Live: a click walks the engine, and the bridge says there is no speech runtime here, so it ends unavailable. */
export const LiveNoRuntime: Story = {
  play: async ({ canvasElement }) => {
    const mic = canvasElement.querySelector<HTMLButtonElement>('[data-action="dictate"]');
    if (mic) await userEvent.click(mic);
  },
};

/** Live: the runtime and model are there but the microphone is refused, so the take fails and offers a retry. */
export const LiveMicRefused: Story = {
  ...LiveNoRuntime,
  parameters: mocked({
    bridge: {
      methods: {
        voiceProbe: async () => ({
          kokoro: { sidecar: false, model: false, onDisk: [], ready: false, failed: false },
          piper: { sidecar: false, onDisk: [], ready: false, failed: false },
          whisper: { runtime: true, model: true, packaged: true },
          apple: { helper: false, available: false },
          logPath: "/Users/sample/.commandslate/voice/tts.log",
        }),
        micAccess: async () => false,
      },
    },
  }),
};

// --- The microphone menu ------------------------------------------------------

type Device = { id: string; label: string };

/** Puts [devices] where the browser lists capture devices, for one story; put back after. */
const withDevices = (devices: Device[]) => () => {
  const media = navigator.mediaDevices as MediaDevices | undefined;
  if (!media) return;
  const listed = devices.map((d) => ({ deviceId: d.id, label: d.label, kind: "audioinput" as const, groupId: "", toJSON: () => d }));
  Object.defineProperty(media, "enumerateDevices", { configurable: true, value: async () => listed });
  return () => void delete (media as { enumerateDevices?: unknown }).enumerateDevices;
};

const DEVICES: Device[] = [
  { id: "mic-builtin", label: "MacBook Pro Microphone" },
  { id: "mic-usb", label: "USB Audio Interface" },
  { id: "mic-headset", label: "Wireless Headset" },
];

/** The engine keeps the choice, and answers with every setting. */
const savesSettings = mocked({
  bridge: { ask: { setSettings: (body) => ({ type: "settings", values: { ...getState().settings, ...body.values } }) } },
});

const openMicMenu = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const trigger = canvasElement.querySelector<HTMLButtonElement>('[data-action="mic-menu"]');
  if (trigger) await userEvent.click(trigger);
};

/** The arrow beside the mic, as the composer has it: the microphone list, read fresh on each open. */
export const MicrophoneMenu: Story = {
  parameters: { controls: { disable: true }, ...savesSettings },
  beforeEach: withDevices(DEVICES),
  render: (args) => (
    <>
      <Dictation {...args} />
      <MicrophoneMenuButton />
    </>
  ),
  play: openMicMenu,
};

/** A mic picked in Settings: it is ticked, and the arrow's tooltip names it. */
export const MicrophoneMenuChosen: Story = {
  ...MicrophoneMenu,
  parameters: { controls: { disable: true }, ...mocked({ store: { settings: { dictation: { inputDeviceId: "mic-usb", inputDeviceLabel: "USB Audio Interface" } } }, bridge: savesSettings.bridge }) },
};

/** A saved mic that is not plugged in: System default is ticked, the take's fallback. */
export const MicrophoneMenuMissing: Story = {
  ...MicrophoneMenu,
  parameters: { controls: { disable: true }, ...mocked({ store: { settings: { dictation: { inputDeviceId: "mic-old", inputDeviceLabel: "Old Desk Microphone" } } }, bridge: savesSettings.bridge }) },
};

/** No capture device: System default alone. */
export const MicrophoneMenuNoDevices: Story = { ...MicrophoneMenu, beforeEach: withDevices([]) };
