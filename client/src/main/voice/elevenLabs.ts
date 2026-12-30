// ElevenLabs, when the operator chose it to speak the call: the voices on
// their account, asked for with their own key. The speech itself is asked
// for by the voice agent (`voice/`), never from here.
import type { ElevenVoice, ElevenRefusal } from "../../shared/voiceCall.ts";

/** `VOICE_ELEVEN_URL` points both this and the agent at a stand-in, for checks. */
const base = () => process.env.VOICE_ELEVEN_URL?.trim() || "https://api.elevenlabs.io/v1";

export class ElevenRefused extends Error {
  constructor(readonly why: ElevenRefusal) {
    super(`ElevenLabs would not list the voices: ${why}.`);
  }
}

export async function elevenVoices(key: string): Promise<ElevenVoice[]> {
  const reply = await fetch(`${base()}/voices`, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!reply) throw new ElevenRefused("unreachable");
  if (!reply.ok) {
    // A key made with restricted access answers 401 too, and says which permission it lacks.
    const said = await reply.text().catch(() => "");
    throw new ElevenRefused(reply.status !== 401 && reply.status !== 403 ? "unreachable" : said.includes("missing_permissions") ? "permission" : "key");
  }
  const body = (await reply.json()) as { voices?: { voice_id?: unknown; name?: unknown }[] };
  return (body.voices ?? []).flatMap((voice) => (typeof voice.voice_id === "string" && typeof voice.name === "string" ? [{ id: voice.voice_id, name: voice.name }] : []));
}
