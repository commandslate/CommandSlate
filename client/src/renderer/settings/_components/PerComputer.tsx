import { Fragment, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

const LOCAL = "local";

type Host = { id: string; name: string };

/**
 * A page read from one computer. With a paired computer connected (env1) a
 * picker at the top shows that computer's in this one's place: a thread run
 * there uses those, not the ones here. [children] is given the picked
 * computer, or nothing for this one.
 */
export function PerComputer(props: { about: string; aboutHost: (host: string) => string; children: (host: Host | undefined) => ReactNode }) {
  const environments = useStore((s) => s.environments);
  const ready = environments.filter((e) => e.state === "ready");
  const [picked, setPicked] = useState(LOCAL);
  // A computer that went offline while picked falls back to this one.
  const host = ready.find((e) => e.id === picked);
  return (
    <>
      {ready.length > 0 && (
        <SettingGroup>
          <SettingRow name={l10n.environments.loginsComputer} about={host ? props.aboutHost(host.name) : props.about} words="computer environment remote host laptop logins sign in">
            <Select
              value={host?.id ?? LOCAL}
              label={l10n.environments.loginsComputer}
              options={[{ value: LOCAL, label: l10n.environments.thisComputer }, ...ready.map((e) => ({ value: e.id, label: e.name }))]}
              onChange={setPicked}
            />
          </SettingRow>
        </SettingGroup>
      )}
      {/* Keyed by computer: nothing read from one is shown as another's. */}
      <Fragment key={host?.id ?? LOCAL}>{props.children(host)}</Fragment>
    </>
  );
}
