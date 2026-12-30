// The voice call's setup as the main process last told it: whether it is on,
// what an install is fetching, whether its servers run. Settings > Voice
// changes it; the bottom bar shows the Call button only while it is on.
import { useSyncExternalStore } from "react";

import type { VoiceCallKeyService, VoiceCallSettings, VoiceCallStatus } from "../../shared/voiceCall.ts";

let status: VoiceCallStatus | null = null;
let watching = false;
const listeners = new Set<() => void>();

const take = (next: VoiceCallStatus) => {
  status = next;
  for (const listener of listeners) listener();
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

export const configureVoiceCall = (patch: Partial<VoiceCallSettings>) => window.commandslate.voiceCallConfigure(patch).then(take);
export const saveVoiceCallKey = (key: string | null, service: VoiceCallKeyService) => window.commandslate.voiceCallKey(key, service).then(take);
export const signInVoiceCall = (start: boolean) => window.commandslate.voiceCallSignIn(start).then(take);
/** Reads the status again; the main process then asks ElevenLabs for the account's voices afresh and tells of them. */
export const refreshVoiceCall = () => void window.commandslate.voiceCallStatus().then(take, () => undefined);
export const retryVoiceCall = () => window.commandslate.voiceCallRetry().then(take);
export const removeVoiceCall = () => window.commandslate.voiceCallRemove().then(take);
