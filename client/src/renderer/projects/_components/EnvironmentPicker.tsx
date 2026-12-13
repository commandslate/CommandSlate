import { ChevronDown, Laptop, Monitor } from "lucide-react";

import type { EnvironmentStatus } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import styles from "./CheckoutPicker.module.scss";

const t = l10n.environments;

function EnvIcon(props: { local: boolean }) {
  return props.local ? <Monitor size={13} /> : <Laptop size={13} />;
}

function disabledReason(env: EnvironmentStatus): string | undefined {
  if (env.state === "ready") return undefined;
  if (env.state === "cert_mismatch") return env.why ?? t.stateCertMismatch;
  if (env.state === "auth_failed") return env.why ?? t.stateAuthFailed;
  if (env.state === "version_mismatch") return env.why ?? t.stateVersionMismatch;
  return t.disabledOffline(env.name);
}

/**
 * Picks which computer runs the new thread: "This computer" or a paired remote
 * environment on the LAN. Remembered per space; offline or mismatched hosts
 * are disabled with their reason.
 */
export function EnvironmentPicker(props: {
  environments: readonly EnvironmentStatus[];
  selected: string;
  onChange: (environmentId: string) => void;
}) {
  if (props.environments.length === 0) return null;
  const current = props.selected === "local" ? null : props.environments.find((e) => e.id === props.selected) ?? null;
  const label = current ? current.name : t.thisComputer;

  return (
    <Menu
      trigger={(expanded, toggle) => (
        <button
          className={styles.chip}
          aria-expanded={expanded}
          title={t.runOnHint}
          data-action="environment"
          data-environment={props.selected}
          onClick={toggle}
        >
          <EnvIcon local={!current} />
          {`${t.runOnLabel}: ${label}`}
          <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            key="local"
            icon={<EnvIcon local />}
            checked={props.selected === "local"}
            onClick={() => (props.onChange("local"), close())}
          >
            {t.thisComputer}
          </MenuItem>
          {props.environments.map((env) => {
            const reason = disabledReason(env);
            return (
              <MenuItem
                key={env.id}
                icon={<EnvIcon local={false} />}
                checked={props.selected === env.id}
                disabled={!!reason}
                hint={reason}
                onClick={() => {
                  if (reason) return;
                  props.onChange(env.id);
                  close();
                }}
              >
                {env.name}
              </MenuItem>
            );
          })}
        </>
      )}
    </Menu>
  );
}
