import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { ModelLogo, ProviderLogo } from "./ProviderLogo.tsx";

const IDS = ["claude", "codex", "grok", "antigravity", "slate", "unknown-agent"];

// The mark follows the theme the store's settings pick, not the toolbar's, so each story seeds both.
const light = { globals: { theme: "light" }, parameters: mocked({ store: (s) => ({ settings: { ...s.settings, themeMode: "light" } }) }) };
const dark = { globals: { theme: "carbon" }, parameters: mocked({ store: (s) => ({ settings: { ...s.settings, themeMode: "dark" } }) }) };

const meta = {
  title: "Providers/ProviderLogo",
  component: ProviderLogo,
  args: { id: "claude", size: 14 },
  argTypes: {
    id: { control: "select", options: IDS },
    size: { control: { type: "range", min: 10, max: 64, step: 1 } },
  },
} satisfies Meta<typeof ProviderLogo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Claude's mark, drawn once for both themes. */
export const Claude: Story = { ...dark };

/** Codex is filed under its maker, with a mark per theme. */
export const CodexDark: Story = { ...dark, args: { id: "codex", size: 32 } };

export const CodexLight: Story = { ...light, args: { id: "codex", size: 32 } };

export const GrokDark: Story = { ...dark, args: { id: "grok", size: 32 } };

export const GrokLight: Story = { ...light, args: { id: "grok", size: 32 } };

/** Google Antigravity's mark, drawn once in colour for both themes. */
export const AntigravityDark: Story = { ...dark, args: { id: "antigravity", size: 32 } };

export const AntigravityLight: Story = { ...light, args: { id: "antigravity", size: 32 } };

/** A provider with no mark gets the plain agent glyph. */
export const Unknown: Story = { ...dark, args: { id: "unknown-agent", size: 32 } };

const all = (size: number) => (
  <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
    {IDS.map((id) => (
      <ProviderLogo key={id} id={id} size={size} />
    ))}
  </div>
);

/** Every mark at the sizes the app draws them, on dark. */
export const AllOnDark: Story = {
  ...dark,
  parameters: { ...dark.parameters, controls: { disable: true } },
  render: () => <div style={{ display: "grid", gap: 12 }}>{[13, 15, 24, 48].map(all)}</div>,
};

/** Every mark on light. */
export const AllOnLight: Story = {
  ...light,
  parameters: { ...light.parameters, controls: { disable: true } },
  render: () => <div style={{ display: "grid", gap: 12 }}>{[13, 15, 24, 48].map(all)}</div>,
};

const models = (
  <div style={{ display: "flex", gap: 16 }}>
    {["qwen3", "gpt-oss", "llama3", "gemma3", "phi4", "mistral", "deepseek-r1", "smollm2", "granite4", "nemotron", "command-r", "glm-5", "kimi-k2", "minimax-m2", "other"].map((model) => (
      <ModelLogo key={model} agent="slate" model={model} size={20} />
    ))}
  </div>
);

/** Local models wear their maker's mark. */
export const ModelsOnDark: Story = { ...dark, render: () => models };

export const ModelsOnLight: Story = { ...light, render: () => models };
