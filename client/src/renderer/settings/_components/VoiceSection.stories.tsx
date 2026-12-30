import type { Meta, StoryObj } from "@storybook/react-vite";
import { VOICE_CALL_DEFAULTS, VOICE_CALL_UNAVAILABLE, type VoiceCallStatus } from "../../../shared/voiceCall.ts";
import { userEvent, waitFor, within } from "storybook/test";

import { emitBridgeEvent, mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { VoiceProbe } from "../../../shared/bridge.ts";
import { KOKORO_VOICES } from "../../../shared/kokoroVoices.ts";
import { l10n } from "../../l10n.ts";
import { VoiceSection } from "./VoiceSection.tsx";

const v = l10n.voice;

const LOG = "/Users/sample/.commandslate/voice/tts.log";

/** What the main process finds: nothing installed unless the story says otherwise. */
function probe(
  kokoro: Partial<VoiceProbe["kokoro"]> = {},
  whisper: Partial<VoiceProbe["whisper"]> = {},
  apple: Partial<VoiceProbe["apple"]> = {},
  piper: Partial<VoiceProbe["piper"]> = {},
): () => Promise<VoiceProbe> {
  return async () => ({
    kokoro: { sidecar: false, model: false, onDisk: [], ready: false, failed: false, ...kokoro },
    piper: { sidecar: !!kokoro.sidecar, onDisk: [], ready: false, failed: false, ...piper },
    whisper: { runtime: false, model: false, packaged: true, ...whisper },
    apple: { helper: false, available: false, ...apple },
    logPath: LOG,
  });
}

const APPLE_READY = { helper: true, available: true };

const INSTALLED = ["af_heart", "bf_emma"];
const KOKORO_READY = { sidecar: true, model: true, onDisk: INSTALLED, ready: true };
const WHISPER_READY = { runtime: true, model: true };

/** The first voice offered for download, by its row's button. */
const firstDownload = KOKORO_VOICES.find((voice) => !INSTALLED.includes(voice.id))!;
const openVoices = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(await within(canvasElement).findByRole("button", { name: v.browseVoices }));
};
// The dialog is portalled to the body, outside the story's canvas.
const downloadFirst = async (context: { canvasElement: HTMLElement }) => {
  await openVoices(context);
  const button = await within(document.body).findByRole("button", { name: v.downloadVoice(firstDownload.label) });
  await userEvent.click(button);
};

const meta = {
  title: "Settings/VoiceSection",
  component: VoiceSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE, settings: {} },
    bridge: { ask: appSettingsAsks, methods: { voiceProbe: probe(KOKORO_READY, WHISPER_READY) } },
  }),
} satisfies Meta<typeof VoiceSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Kokoro and whisper installed: the voice select with its credit, the voices to download, and dictation ready. */
export const Ready: Story = { parameters: mocked({ store: { settings: { voiceId: "kokoro:bf_emma" } } }) };

/** Piper is offered off macOS only. */
const LINUX = { ...SAMPLE_MACHINE, platform: "linux" as const, home: "/home/sample" };

/** Piper picked on Linux with two of its voices installed: its voice select, a voice's own credit, and Piper's catalog to download. */
export const PiperReady: Story = {
  parameters: mocked({
    store: { machine: LINUX, settings: { voiceEngine: "piper", piperVoiceId: "piper:en_GB-alba-medium" } },
    bridge: { methods: { voiceProbe: probe(KOKORO_READY, WHISPER_READY, {}, { sidecar: true, onDisk: ["en_GB-alba-medium", "en_US-joe-medium"], ready: true }) } },
  }),
};

/** Piper picked on Linux with none of its voices yet: nothing is read aloud, and Piper's voices are offered. */
export const PiperNothingInstalled: Story = { parameters: mocked({ store: { machine: LINUX, settings: { voiceEngine: "piper" } } }) };

/** Piper picked on macOS: read-aloud is Kokoro all the same, and the engine choice is not shown. */
export const PiperPickedOnMac: Story = { parameters: mocked({ store: { settings: { voiceEngine: "piper", voiceId: "kokoro:bf_emma" } } }) };

/** Nothing installed: nothing is read aloud until a Kokoro voice is downloaded, and dictation has no runtime. */
export const NothingInstalled: Story = { parameters: mocked({ bridge: { methods: { voiceProbe: probe() } } }) };

/** The Kokoro voices dialog, open. */
export const VoicesDialog: Story = { play: openVoices };

/** Every Kokoro voice installed: nothing left to download. */
export const AllVoicesInstalled: Story = {
  parameters: mocked({ bridge: { methods: { voiceProbe: probe({ ...KOKORO_READY, onDisk: KOKORO_VOICES.map((voice) => voice.id) }, WHISPER_READY) } } }),
};

/** Voices on disk the sidecar cannot run: they are marked unusable with the build script to run. */
export const SidecarMissing: Story = {
  parameters: mocked({ bridge: { methods: { voiceProbe: probe({ sidecar: false, model: true, onDisk: INSTALLED }, WHISPER_READY) } } }),
};

/** Voices on disk that failed to load: they point at the log. */
export const KokoroLoadFailed: Story = {
  parameters: mocked({ bridge: { methods: { voiceProbe: probe({ sidecar: true, model: true, onDisk: INSTALLED, failed: true }, WHISPER_READY) } } }),
};

/** whisper is installed but its model is not: the download offer. */
export const DictationModelMissing: Story = { parameters: mocked({ bridge: { methods: { voiceProbe: probe(KOKORO_READY, { runtime: true, model: false }) } } }) };

/** The speech model downloading, part way. */
export const DictationModelDownloading: Story = {
  parameters: mocked({ bridge: { methods: { voiceProbe: probe(KOKORO_READY, { runtime: true, model: false }) } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: v.download }));
    emitBridgeEvent({ type: "voiceDownload", key: "whisper-model", received: 96, total: 240 });
  },
};

/** A voice downloading, before its size is known, then part way. */
export const VoiceDownloading: Story = {
  play: async (context) => {
    await downloadFirst(context);
    const key = `kokoro:${firstDownload.id}`;
    await waitFor(() => within(document.body).getByRole("button", { name: v.cancelDownload }));
    emitBridgeEvent({ type: "voiceDownload", key, received: 200_000, total: firstDownload.bytes });
  },
};

/** A voice download that failed says why in its row. */
export const VoiceDownloadFailed: Story = {
  parameters: mocked({ bridge: { methods: { voiceDownload: async () => "the server answered 503" } } }),
  play: downloadFirst,
};

/** Dictation tuned: more threads, a wider beam, both decode options off, and a saved mic that is not attached. */
export const DictationTuned: Story = {
  parameters: mocked({
    store: {
      settings: {
        dictation: { threads: 8, beamSize: 6, temperatureFallback: false, suppressNonSpeech: false, inputDeviceId: "usb-mic", inputDeviceLabel: "Sample USB Microphone" },
      },
    },
  }),
};

/** A Mac with Apple Speech and no engine chosen: Apple Speech is used, and whisper.cpp's tuning is hidden. */
export const AppleSpeech: Story = { parameters: mocked({ bridge: { methods: { voiceProbe: probe(KOKORO_READY, WHISPER_READY, APPLE_READY) } } }) };

/** Apple Speech chosen on a Mac below macOS 26: the reason, and whisper.cpp to switch to. */
export const AppleSpeechUnavailable: Story = {
  parameters: mocked({
    store: { settings: { dictation: { engine: "apple" } } },
    bridge: { methods: { voiceProbe: probe(KOKORO_READY, WHISPER_READY, { helper: true, available: false, reason: "Apple Speech needs macOS 26 or later." }) } },
  }),
};

/** Dictation off: no input or tuning, and no mic in any field. */
export const DictationOff: Story = { parameters: mocked({ store: { settings: { dictation: { engine: "off" } } } }) };

/** Words to skip changed from the defaults: the reset shows. */
export const CustomSkipWords: Story = { parameters: mocked({ store: { settings: { dictation: { skipWords: ["um", "ah", "like", "you know"] } } } }) };

/** Windows, with no runtime: the reason names the Windows install. */
export const WindowsNoRuntime: Story = {
  parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" } }, bridge: { methods: { voiceProbe: probe() } } }),
};

/** No workspace open: the page waits for one, as the board's voice panel does. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };

const callStatus = (settings: Partial<VoiceCallStatus["settings"]>, more: Partial<VoiceCallStatus> = {}): VoiceCallStatus => ({
  ...VOICE_CALL_UNAVAILABLE,
  supported: true,
  state: "ready",
  diskBytes: 3_200_000_000,
  ...more,
  settings: { ...VOICE_CALL_DEFAULTS, enabled: true, ...settings },
});
const withCall = (status: VoiceCallStatus) => mocked({ bridge: { methods: { voiceCallStatus: async () => status, voiceCallSignIn: async () => status } } });

/** The voice call on its free setup: one choice and the voice, the rest under Advanced. */
export const VoiceCallFree: Story = { parameters: withCall(callStatus({})) };

/** Best quality chosen with nothing authorised yet: what is left to do, and where. */
export const VoiceCallBestNeedsKeys: Story = { parameters: withCall(callStatus({ answer: "claude", speak: "elevenlabs" })) };

/** Best quality, ready: both keys saved and the account's voices listed. */
export const VoiceCallBestReady: Story = {
  parameters: withCall(callStatus({ answer: "claude", speak: "elevenlabs", elevenVoice: "sampleVoiceOne1" }, { keySet: true, speakKeySet: true, elevenVoices: Array.from({ length: 40 }, (_, i) => ({ id: i === 0 ? "sampleVoiceOne1" : `sampleVoice${i + 1}`, name: `Sample Voice ${i + 1}` })) })),
};
