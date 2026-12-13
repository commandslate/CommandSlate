// What the running plugins put on a thread's row (badges.set), drawn as the
// row's Ticket part wherever Settings > Appearance > Thread rows places it:
// one chip a plugin, its mark or icon, its key in bold, and its status's dot.
// The reminder text and the status's name are in the chip's tooltip.
import { PluginIcon } from "../_lib/iconSpec.tsx";
import { usePlugins } from "../_lib/plugins.ts";
import type { ThreadBadge } from "../../../shared/plugins.ts";
import { Mark } from "./Mark.tsx";
import styles from "./ThreadBadges.module.scss";

const COLOR = /^#?[0-9a-f]{6}$/i;
const hex = (color: string | undefined) => (COLOR.test(color ?? "") ? `#${color!.replace("#", "")}` : undefined);

/** The badges the running plugins put on [threadId], by plugin. */
export function useThreadBadges(threadId: string): (readonly [string, ThreadBadge])[] {
  const badges = usePlugins((s) => s.badges);
  const running = usePlugins((s) => s.installed);
  return Object.entries(badges).flatMap(([plugin, mine]) => {
    const badge = mine[threadId];
    return badge && running?.some((p) => p.enabled && p.manifest.id === plugin) ? [[plugin, badge] as const] : [];
  });
}

/** [badges] as the row's Ticket part: a chip each, side by side. */
export function TicketChips(props: { badges: (readonly [string, ThreadBadge])[] }) {
  return (
    <span className={styles.chips}>
      {props.badges.map(([plugin, badge]) => (
        <TicketChip key={plugin} plugin={plugin} badge={badge} />
      ))}
    </span>
  );
}

function TicketChip(props: { plugin: string; badge: ThreadBadge }) {
  const { badge } = props;
  const about = badge.title ?? (badge.text ? `${badge.label} · ${badge.text}` : badge.label);
  const tip = badge.status ? `${about} · ${badge.status}` : about;
  return (
    <span className={styles.chip} data-row-ticket={badge.label} data-plugin={props.plugin} title={tip}>
      {badge.image ? <Mark plugin={props.plugin} mark={{ image: badge.image, name: badge.label, color: hex(badge.imageColor) }} /> : <PluginIcon icon={badge.icon ?? "ticket"} size={10} className={styles.glyph} />}
      <b className={styles.key}>{badge.label}</b>
      {badge.status && <i className={styles.dot} style={{ background: hex(badge.color) }} />}
    </span>
  );
}
