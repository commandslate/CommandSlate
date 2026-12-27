import { ArrowRight, Laptop } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { providerName } from "../../providers/providers.ts";
import { useStore } from "../../store.ts";
import styles from "./ForkMarker.module.scss";

/**
 * The line in a conversation where the thread moved to another agent:
 * everything above it was said before the move, and came with the thread.
 */
export function HandoffMarker(props: { handoff: NonNullable<ChatMessage["handoff"]> }) {
  const { from, to, computer, toComputer, imported } = props.handoff;
  const providers = useStore((s) => s.providers);
  // Moved from another computer (tmove1): the agent is the same either side.
  if (computer) {
    const words = l10n.computerMarker(computer, toComputer);
    return (
      <div className={styles.marker} role="separator" data-message="handoff-marker" data-handoff-computer={computer}>
        <span className={styles.words} title={words}>
          <Laptop size={12} className={styles.mark} />
          <span className={styles.text}>{words}</span>
        </span>
      </div>
    );
  }
  // Brought in from the CLI itself (convi1): the agent is the same either side.
  if (imported) {
    const words = l10n.importedMarker(providerName(providers, from));
    return (
      <div className={styles.marker} role="separator" data-message="handoff-marker" data-handoff-imported>
        <span className={styles.words} title={words}>
          <ProviderLogo id={from} size={12} />
          <span className={styles.text}>{words}</span>
        </span>
      </div>
    );
  }
  return (
    <div className={styles.marker} role="separator" data-message="handoff-marker" data-handoff-from={from} data-handoff-to={to}>
      <span className={styles.words} title={l10n.handoffMarker(providerName(providers, from), providerName(providers, to))}>
        <ProviderLogo id={from} size={12} />
        <ArrowRight size={12} className={styles.mark} />
        <ProviderLogo id={to} size={12} />
        <span className={styles.text}>{l10n.handoffMarker(providerName(providers, from), providerName(providers, to))}</span>
      </span>
    </div>
  );
}
