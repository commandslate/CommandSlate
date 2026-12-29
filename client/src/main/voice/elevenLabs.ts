// ElevenLabs, when the operator chose it to speak the call: the voices on
// their account, asked for with their own key. The speech itself is asked
// for by the voice agent (`voice/`), never from here.
import type { ElevenVoice } from "../../shared/voiceCall.ts";

/** `VOICE_ELEVEN_URL` points both this and the agent at a stand-in, for checks. */
const base = () => process.env.VOICE_ELEVEN_URL?.trim() || "https://api.elevenlabs.io/v1";

export async function elevenVoices(key: string): Promise<ElevenVoice[]> {
  const reply = await fetch(`${base()}/voices`, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15_000) });
  if (!reply.ok) throw new Error(`ElevenLabs answered ${reply.status}.`);
  const body = (await reply.json()) as { voices?: { voice_id?: unknown; name?: unknown }[] };
  return (body.voices ?? []).flatMap((voice) => (typeof voice.voice_id === "string" && typeof voice.name === "string" ? [{ id: voice.voice_id, name: voice.name }] : []));
}
