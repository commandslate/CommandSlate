// The account segment in the bottom bar: the account the space's default
// agent (else Claude Code, else the first harness) starts new panes on, and
// a click opens the switcher. With no harness installed it is a plain
// "Accounts" segment whose panel looks again. It shows nothing while the
// engine does not run the switcher (hacct1).
import { LoaderCircle, UserRound } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { showSettings, useStore } from "../store.ts";
import { Menu } from "../ui/Menu.tsx";
import { useSpaceTuning } from "../providers/providers.ts";
import { leadOf, nameOf, resolvedOf, useAccounts, type AccountProvider } from "./accounts.ts";
import styles from "./AccountSwitcher.module.scss";
import { AccountsPanel } from "./_components/AccountsPanel.tsx";

const l = l10n.accounts;

export function AccountSwitcher() {
  const [open, setOpen] = useState(false);
  const accounts = useAccounts(open);
  const openRequests = useStore((s) => s.accountSwitcherRequests);
  const spaceLead = useSpaceTuning()?.provider;
  if (!accounts.available) return null;
  const providers = accounts.view.providers;
  const lead = leadOf(providers, spaceLead);
  const current = (p: AccountProvider) => {
    const slot = resolvedOf(p);
    return slot ? nameOf(p, slot) : "";
  };
  const leadName = lead ? current(lead) : l.accounts;
  const tooltip = lead ? [...providers.map((p) => `${p.displayName}: ${current(p)}`), l.switchAccount].join("\n") : l.noHarnessFound;
  const label = !lead ? l.accounts : l.harnessIsUsing(lead.displayName, leadName);
  const icon = accounts.view.signingIn !== null ? <LoaderCircle size={13} className={styles.spin} /> : lead ? <ProviderLogo id={lead.id} size={13} /> : <UserRound size={13} />;
  return (
    <Menu
      up
      right
      bare
      openRequests={openRequests}
      trigger={(isOpen, toggle) => (
        <button className={styles.segment} title={tooltip} aria-label={label} aria-expanded={isOpen} data-action="account-switcher" onClick={toggle}>
          {icon}
          <span className={styles.name}>{leadName}</span>
        </button>
      )}
    >
      {(close) => (
        <Shown onShown={setOpen}>
          <AccountsPanel
            accounts={accounts}
            onManage={() => {
              close();
              showSettings(true, "connections#integrations");
            }}
          />
        </Shown>
      )}
    </Menu>
  );
}

/** Tells the segment while its panel is up, so the view is read again and kept fresh. */
function Shown(props: { onShown: (shown: boolean) => void; children: ReactNode }) {
  const { onShown } = props;
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return props.children;
}
