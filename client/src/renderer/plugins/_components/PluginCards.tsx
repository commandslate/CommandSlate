// The cards installed plugins show above one composer (`cs.cards.show`), each
// a surface drawn with the page catalog, in plugin then card order.
import { useMemo } from "react";

import { cardSurface, usePlugins, type CardTarget } from "../_lib/plugins.ts";
import styles from "./PluginCards.module.scss";
import { PluginSurface } from "./LazyPluginSurface.ts";

export function PluginCards(props: { target: CardTarget }) {
  const cards = usePlugins((s) => s.cards);
  const shown = useMemo(
    () =>
      Object.entries(cards)
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([plugin, mine]) => Object.entries(mine).filter(([, at]) => at === props.target).map(([id]) => ({ plugin, id }))),
    [cards, props.target],
  );
  if (shown.length === 0) return null;
  return (
    <div className={styles.cards}>
      {shown.map(({ plugin, id }) => (
        <div key={`${plugin}/${id}`} className={styles.card} data-plugin-card={`${plugin}/${id}`}>
          <PluginSurface plugin={plugin} surface={cardSurface(id)} />
        </div>
      ))}
    </div>
  );
}
