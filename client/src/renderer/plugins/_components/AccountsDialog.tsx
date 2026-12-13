// Every sign-in a plugin holds: which of its sites this workspace shows
// (`show` {site, shown}), each site's status rules (`setRules` {site,
// rules}), signing in again (`reconnect` {provider}) or out (`disconnect`
// {account}), adding another (`connect` {provider}), and `close`.
import { createComponentImplementation } from "@a2ui/react";
import { Plus } from "lucide-react";

import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { AccountsDialogApi } from "../_lib/pageApis.ts";
import { usePage, wordsOf } from "../_lib/pageContext.ts";
import styles from "./AccountsDialog.module.scss";
import { Mark, type MarkSpec } from "./Mark.tsx";

type Rules = { title: string; events: { event: string; label: string; value: string | null }[]; names: string[] | "failed" | null; agentsMayClose: boolean };

/** One site's rules: a status, or Do nothing, for each moment of a thread; a saved one its teams lack stays on offer. */
function RulesEditor(props: { rules: Rules; w: ReturnType<typeof wordsOf>; onChange: (rules: Record<string, unknown>) => void }) {
  const { rules, w } = props;
  const names = Array.isArray(rules.names) ? rules.names : [];
  const values = (): Record<string, unknown> => ({ ...Object.fromEntries(rules.events.map((e) => [e.event, e.value])), agentsMayClose: rules.agentsMayClose });
  return (
    <div className={styles.rules} data-part="issue-rules">
      <div className={styles.rulesTitle}>{rules.title}</div>
      {rules.events.map(({ event, label, value: current }) => {
        const known = current === null ? undefined : names.find((n) => n.toLowerCase() === current.toLowerCase());
        const options = [
          { value: "", label: w("rulesDoNothing") },
          ...names.map((n) => ({ value: n, label: n })),
          ...(current !== null && known === undefined ? [{ value: current, label: current }] : []),
        ];
        return (
          <div key={event} className={styles.ruleRow} data-rule={event}>
            <span className={styles.ruleLabel}>{label}</span>
            <Select label={label} value={known ?? current ?? ""} options={options} onChange={(v) => props.onChange({ ...values(), [event]: v || null })} />
          </div>
        );
      })}
      {rules.names === "failed" && <Note>{w("rulesReadFailed")}</Note>}
      <div className={styles.hint}>{w("rulesHint")}</div>
      <div title={w("agentsMayCloseHint")}>
        <Checkbox checked={rules.agentsMayClose} data-action="agents-may-close" onChange={(on) => props.onChange({ ...values(), agentsMayClose: on })}>
          {w("agentsMayClose")}
        </Checkbox>
      </div>
    </div>
  );
}

export const PluginAccountsDialog = createComponentImplementation(AccountsDialogApi, ({ props }) => {
  const { emit } = usePage();
  const w = wordsOf(props.strings);
  const close = () => emit("close");
  return (
    <Dialog title={props.title} onClose={close}>
      <DialogBody>{props.lead}</DialogBody>
      <div className={styles.list}>
        {props.accounts.map((account) => {
          const reconnect = (
            <Button variant="quiet" data-action="reconnect" disabled={props.busy} onClick={() => emit("reconnect", { provider: account.provider })}>
              {w("reconnect")}
            </Button>
          );
          return (
            <div key={account.id} className={styles.signIn} data-sign-in={account.id}>
              <div className={styles.head}>
                <Mark mark={account.mark as MarkSpec | undefined} large />
                <div className={styles.words}>
                  <div className={styles.name}>{account.name}</div>
                  <div className={account.warn ? styles.status : styles.about}>{account.about}</div>
                </div>
                {account.warn && reconnect}
                <Button variant="danger" data-action="disconnect" title={account.disconnectHint} onClick={() => emit("disconnect", { account: account.id })}>
                  {w("disconnect")}
                </Button>
              </div>
              {account.sites.map((site) => (
                <div key={site.id} className={styles.siteBlock} data-site={site.id}>
                  <div className={styles.site}>
                    <span className={styles.siteName}>{site.label}</span>
                    {site.status && <span className={styles.status}>{site.status}</span>}
                    <span className={styles.about}>{w("showHere")}</span>
                    <Switch on={site.shown} label={w("showHere")} onChange={(shown) => emit("show", { site: site.id, shown })} />
                  </div>
                  {site.noAccess && (
                    <div className={styles.site}>
                      <span className={styles.noAccess}>{site.noAccess}</span>
                      {!account.warn && reconnect}
                    </div>
                  )}
                  {site.rules && <RulesEditor rules={site.rules as Rules} w={w} onChange={(rules) => emit("setRules", { site: site.id, rules })} />}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {props.refused && <Refusal>{props.refused}</Refusal>}
      <div className={styles.more}>
        {props.add.map((p) => (
          <Button key={p.provider} variant="quiet" disabled={props.busy} data-action="connect-another" onClick={() => emit("connect", { provider: p.provider })}>
            <Plus size={13} />
            {p.label}
          </Button>
        ))}
      </div>
      {props.waiting && <DialogBody>{props.waiting}</DialogBody>}
      <DialogActions>
        <Button onClick={close}>{w("close")}</Button>
      </DialogActions>
    </Dialog>
  );
});
