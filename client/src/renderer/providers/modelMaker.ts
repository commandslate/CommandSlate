/**
 * Who makes an open model, by its family's name; each has a mark in
 * assets/branding/providers. The first match wins, so the families that are
 * built on another's model (DeepSeek's distils, Nemotron) come before it.
 */
const FAMILIES: [RegExp, string][] = [
  [/deepseek/, "deepseek"],
  [/nemotron/, "nvidia"],
  [/qwen|qwq/, "qwen"],
  [/gpt-oss/, "openai"],
  [/\b(code)?llama/, "meta"],
  [/gemma/, "google"],
  [/\bphi/, "microsoft"],
  [/mistral|mixtral|ministral|magistral|devstral|codestral/, "mistral"],
  [/smollm/, "huggingface"],
  [/granite/, "ibm"],
  [/\bcommand-|\baya/, "cohere"],
  [/\bglm|chatglm/, "zhipu"],
  [/\bkimi/, "moonshot"],
  [/minimax/, "minimax"],
];

/** The maker of [model], or null for a family not known here. An owner before the name (`hf.co/owner/name`) is not its maker. */
export function makerOf(model: string): string | null {
  const name = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  return FAMILIES.find(([family]) => family.test(name))?.[1] ?? null;
}
