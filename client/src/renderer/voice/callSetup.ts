// The voice call's setup as the main process last told it: whether it is on,
// what an install is fetching, whether its servers run. Settings > Voice
// changes it; the bottom bar shows the Call button only while it is on.
import { useSyncExternalStore } from "react";

import type { VoiceCallKeyService, VoiceCallSettings, VoiceCallStatus } from "../../shared/voiceCall.ts";

let status: VoiceCallStatus | null = null;
let watching = false;
const listeners = new Set<() => void>();

let told = 0;

const take = (next: VoiceCallStatus) => {
  told += 1;
  status = next;
  for (const listener of listeners) listener();
};

/** An ask's answer, dropped when the main process has told of a newer status since the ask was made. */
const answered = (ask: Promise<VoiceCallStatus>): Promise<void> => {
  const at = told;
  return ask.then((next) => {
    if (told === at) take(next);
  });
};

function watch(): void {
  if (watching) return;
  watching = true;
  const bridge = window.commandslate;
  bridge.onEvent((event) => {
    if (event.type === "voiceCall") take(event.status);
  });
  void bridge.voiceCallStatus().then(take, () => undefined);
}

/** Null until the main process has answered once. */
export const useVoiceCallSetup = (): VoiceCallStatus | null =>
  useSyncExternalStore(
    (listener) => {
      watch();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );

export const configureVoiceCall = (patch: Partial<VoiceCallSettings>) => answered(window.commandslate.voiceCallConfigure(patch));
export const saveVoiceCallKey = (key: string | null, service: VoiceCallKeyService) => answered(window.commandslate.voiceCallKey(key, service));
export const signInVoiceCall = (start: boolean) => answered(window.commandslate.voiceCallSignIn(start));
/** Reads the status again; the main process then asks ElevenLabs for the account's voices afresh and tells of them. */
export const refreshVoiceCall = () => void answered(window.commandslate.voiceCallStatus()).catch(() => undefined);
export const retryVoiceCall = () => answered(window.commandslate.voiceCallRetry());
export const removeVoiceCall = () => answered(window.commandslate.voiceCallRemove());
