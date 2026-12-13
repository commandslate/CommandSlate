// Google Antigravity (`agy`) as the engine's `providers` answer lists it, in
// one place for every story. The model ids are placeholders in gemini-3
// style, not read from `agy models`. The levels are the ones `agy --effort`
// takes.
import type { Provider } from "../../src/engine/wire.ts";

const ANTIGRAVITY_MODELS: Provider["models"] = [
  { id: "gemini-3-pro", name: "Gemini 3 Pro", description: "Most capable, for hard coding work", primary: true },
  { id: "gemini-3-flash", name: "Gemini 3 Flash", description: "Faster and lighter", primary: true },
];

const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export const ANTIGRAVITY: Provider = {
  id: "antigravity",
  name: "Google Antigravity",
  installed: true,
  takesTurns: true,
  steer: "join",
  models: ANTIGRAVITY_MODELS,
  efforts: ANTIGRAVITY_EFFORTS,
  defaultModel: "gemini-3-pro",
  defaultEffort: "medium",
};
