// A plugin's small mark: one shape from its folder, drawn as a mask in its
// colour (the text colour when it names none), alone or in a tile.
import { useAsset } from "../_lib/plugins.ts";
import { usePage } from "../_lib/pageContext.ts";
import styles from "./Mark.module.scss";

export type MarkSpec = { image?: string; color?: string; name?: string };

/** With [large], the mark in its tile, as a connect page or an accounts list shows it. */
export function Mark(props: { mark: MarkSpec | undefined; large?: boolean; plugin?: string }) {
  const page = usePage();
  const url = useAsset(props.plugin ?? page.plugin, props.mark?.image);
  const glyph = url ? (
    <i
      className={styles.mark}
      role="img"
      aria-label={props.mark?.name}
      style={{ maskImage: `url("${url}")`, backgroundColor: props.mark?.color || undefined }}
    />
  ) : (
    <i className={styles.mark} />
  );
  return props.large ? <span className={styles.tile}>{glyph}</span> : glyph;
}
