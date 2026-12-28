// A provider's mark, from the app's own branding folder so there is one copy.
// A provider with no mark there gets the plain agent glyph. A mark drawn in
// one colour for each theme (OpenAI's, Grok's) is drawn as a mask filled black
// or white by the colour scheme of wherever it sits, not by the window's
// theme, so it stays dark on a light surface inside a dark window too.
import { Bot } from "lucide-react";

import { makerOf } from "./modelMaker.ts";
import styles from "./ProviderLogo.module.scss";

const marks = import.meta.glob<string>("../../../../assets/branding/providers/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Where a provider's mark is filed under its maker's name rather than its id. */
const filedAs: Record<string, string> = { codex: "openai", muse: "meta" };

const named = (name: string) => Object.entries(marks).find(([path]) => path.endsWith(`/${name}.svg`))?.[1];

/** A mark drawn once for both themes, in its own colours. */
const fullColour = (id: string) => named(filedAs[id] ?? id);

/** The shape of a one-colour mark that comes as a light and dark pair; its light side, black on clear. */
const oneColour = (id: string) => named(`${filedAs[id] ?? id}_light`);

export function ProviderLogo(props: { id: string; size?: number }) {
  const size = props.size ?? 14;
  const full = fullColour(props.id);
  if (full) return <img src={full} width={size} height={size} alt="" draggable={false} data-mark={props.id} />;
  const shape = oneColour(props.id);
  if (!shape) return <Bot size={size} />;
  return <span className={styles.mask} style={{ inlineSize: size, blockSize: size, maskImage: `url("${shape}")` }} aria-hidden data-mark={props.id} />;
}

/** The mark of what answers: for Slate, which runs other makers' models, the model's maker; for any other agent, its own. */
export function ModelLogo(props: { agent: string; model?: string; size?: number }) {
  const maker = props.agent === "slate" && props.model ? makerOf(props.model) : null;
  return <ProviderLogo id={maker ?? props.agent} size={props.size} />;
}
