import { PERMISSION_STEPS, type PermissionStep } from "../store.ts";

/** The steps the first run still has to ask about on this machine; none off macOS, which has no such prompts. */
export function pendingSteps(platform: string | undefined, settled: Record<string, unknown> | undefined): PermissionStep[] {
  if (platform !== "darwin" || !settled) return [];
  return PERMISSION_STEPS.filter((step) => !(step in settled));
}
