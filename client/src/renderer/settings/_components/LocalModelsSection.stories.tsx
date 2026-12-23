import type { Meta, StoryObj } from "@storybook/react-vite";

import type { LocalModelsReply } from "../../../engine/wire.ts";
import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { LocalModelsSection } from "./LocalModelsSection.tsx";

const GB = 1024 ** 3;

const MODELS: LocalModelsReply = {
  type: "localModels",
  state: "running",
  agent: "ready",
  memoryBytes: 48 * GB,
  installed: [
    { name: "gpt-oss:20b", bytes: 13_793_441_427, parameters: "20.9B", tools: true },
    { name: "gemma:2b", bytes: 1_700_000_000, parameters: "3B", tools: false },
  ],
  suggested: [
    { name: "qwen3-coder-next", bytes: 51_741_611_333, fit: "tooBig" },
    { name: "qwen3.6:35b", bytes: 22_621_314_161, fit: "good" },
    { name: "qwen3-coder:30b", bytes: 18_556_700_222, fit: "tight" },
  ],
  pulls: [],
};

const reading = (over: Partial<LocalModelsReply>) => {
  const reply = { ...MODELS, ...over };
  return mocked({ bridge: { ask: { localModels: () => reply, localModelAction: () => reply } } });
};

const meta = {
  title: "Settings/LocalModelsSection",
  component: LocalModelsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {} },
    bridge: { ask: { localModels: () => MODELS, localModelAction: () => MODELS } },
  }),
} satisfies Meta<typeof LocalModelsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two installed, one of which cannot use tools, and what fits the memory. */
export const Default: Story = {};

/** One downloading, one just asked for, one that failed. */
export const Downloading: Story = {
  parameters: reading({
    pulls: [
      { name: "qwen3.6:35b", received: 8 * GB, total: 21 * GB, error: null },
      { name: "qwen3.5:9b", received: 0, total: 0, error: null },
      { name: "hf.co/someone/nothing", received: 0, total: 0, error: "pull model manifest: file does not exist" },
    ],
  }),
};

/** Ollama is not on this computer. */
export const NoOllama: Story = { parameters: reading({ state: "missing", installed: [] }) };

/** Ollama is here and not running. */
export const Stopped: Story = { parameters: reading({ state: "stopped", installed: [] }) };

/** Slate's config names another service. */
export const SlateElsewhere: Story = { parameters: reading({ agent: "elsewhere" }) };
