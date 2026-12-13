// The bottom bar's usage: one per signed-in harness, its logo and how much
// of its plan limit is used, the figure tinted as it nears the limit. A
// harness with no figure shows a dash, never a zero. A click opens the
// detail, read again as it opens.
import { l10n } from "../l10n.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { Menu } from "../ui/Menu.tsx";
import { UsagePanel } from "./_components/UsagePanel.tsx";
import { level, useHarnessUsage, type HarnessUsage } from "./usage.ts";
import styles from "./UsageBars.module.scss";

export function UsageBars() {
  const { harnesses, refresh } = useHarnessUsage();
  return (
    <>
      {harnesses.map((usage) => (
        <Menu
          key={usage.provider}
          up
          right
          bare
          trigger={(open, toggle) => (
            <button
              className={styles.segment}
              aria-expanded={open}
              aria-label={label(usage)}
              title={usage.known ? l10n.usageTooltip(usage.name) : l10n.usageTooltipNoData(usage.name)}
              data-usage={usage.provider}
              onClick={() => {
                if (!open) refresh();
                toggle();
              }}
            >
              <ProviderLogo id={usage.provider} size={12} />
              {usage.known && usage.percent !== undefined ? <span data-level={level(usage.percent)}>{`${Math.round(Math.min(usage.percent, 999))}%`}</span> : <span className={styles.none}>–</span>}
            </button>
          )}
        >
          {(shut) => <UsagePanel harnesses={harnesses} first={usage.provider} onGo={shut} />}
        </Menu>
      ))}
    </>
  );
}

function label(usage: HarnessUsage): string {
  if (!usage.known || usage.percent === undefined) return l10n.usageSemanticsNoData(usage.name);
  const percent = Math.round(usage.percent);
  return usage.windowLabel ? l10n.usageSemanticsWindow(usage.name, percent, usage.windowLabel.toLowerCase()) : l10n.usageSemantics(usage.name, percent);
}
