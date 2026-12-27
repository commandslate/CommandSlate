// Settings > Connections > Other agents (acpa1): ACP agents added by their
// command. The engine starts one before it keeps it, so what is listed has
// answered, and its values never come back to a window.
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import type { AcpAgent, AcpAgentsReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { ask, loadProviders, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./AcpAgentsGroup.module.scss";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.acpAgents;

/** `NAME=value` lines; a name alone is null, which keeps the value stored. */
function variablesIn(text: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line) continue;
    const at = line.indexOf("=");
    out[at < 0 ? line : line.slice(0, at).trim()] = at < 0 ? null : line.slice(at + 1).trim();
  }
  return out;
}

export function AcpAgentsGroup(props: { environmentId?: string }) {
  const { environmentId } = props;
  const served = useStore((s) => (environmentId ? s.environments.find((e) => e.id === environmentId)?.capabilities : s.status?.capabilities)?.includes("acpa1") ?? false);
  const [agents, setAgents] = useState<AcpAgent[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [editing, setEditing] = useState<AcpAgent | "new" | null>(null);
  const [removing, setRemoving] = useState<AcpAgent | null>(null);
  useEffect(() => {
    if (!served) return;
    let current = true;
    ask({ type: "acpAgents" }, "acpAgents", environmentId).then(
      (reply) => current && setAgents(reply.agents),
      (e: Error) => current && setRefused(e.message),
    );
    return () => void (current = false);
  }, [served, environmentId]);
  if (!served) return null;

  const take = (reply: AcpAgentsReply) => {
    setAgents(reply.agents);
    // The model menu lists this computer's agents.
    if (!environmentId) void loadProviders();
  };
  return (
    <SettingGroup
      title={t.title}
      note={t.note}
      action={
        <Button variant="quiet" data-action="add-acp-agent" onClick={() => setEditing("new")}>
          <Plus size={13} />
          {t.add}
        </Button>
      }
    >
      {agents?.length === 0 && <SettingRow name={t.none} about={t.noneAbout} words="acp agent client protocol gemini goose opencode">{null}</SettingRow>}
      {agents?.map((agent) => (
        <SettingRow
          key={agent.id}
          logo={<ProviderLogo id={agent.id} size={20} />}
          name={agent.name}
          about={agent.installed ? [agent.command, agent.models > 0 && t.models(agent.models)].filter(Boolean).join(" · ") : t.missing}
          words="acp agent client protocol"
        >
          <IconButton title={t.edit(agent.name)} aria-label={t.edit(agent.name)} data-action="edit-acp-agent" data-agent={agent.id} onClick={() => setEditing(agent)}>
            <Pencil size={14} />
          </IconButton>
          <IconButton title={t.remove(agent.name)} aria-label={t.remove(agent.name)} data-action="remove-acp-agent" data-agent={agent.id} onClick={() => setRemoving(agent)}>
            <Trash2 size={14} />
          </IconButton>
        </SettingRow>
      ))}
      {refused && <Refusal>{refused}</Refusal>}
      {editing && <AgentForm agent={editing === "new" ? null : editing} environmentId={environmentId} onSaved={take} onClose={() => setEditing(null)} />}
      {removing && (
        <Confirm
          title={t.removeTitle(removing.name)}
          body={t.removeBody}
          action={t.removeAction}
          danger
          onConfirm={async () => take(await ask({ type: "acpAgentAction", action: "remove", agentId: removing.id }, "acpAgents", environmentId))}
          onClose={() => setRemoving(null)}
        />
      )}
    </SettingGroup>
  );
}

/** Adds an agent, or changes one; it stays open with why while the agent does not work. */
export function AgentForm(props: { agent: AcpAgent | null; environmentId?: string; onSaved: (reply: AcpAgentsReply) => void; onClose: () => void }) {
  const { agent } = props;
  const [name, setName] = useState(agent?.name ?? "");
  const [command, setCommand] = useState(agent?.command ?? "");
  const [env, setEnv] = useState(agent?.variables.join("\n") ?? "");
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const save = () =>
    attempt(async () => props.onSaved(await ask({ type: "acpAgentAction", action: "save", agentId: agent?.id, name, command, env: variablesIn(env) }, "acpAgents", props.environmentId)));
  return (
    <Dialog title={agent ? t.formEdit : t.formAdd} onClose={props.onClose}>
      <DialogBody>{t.formAbout}</DialogBody>
      <div className={styles.form} data-panel="acp-agent">
        <label className={styles.field}>
          <span>{t.name}</span>
          <Field autoFocus value={name} placeholder={t.namePlaceholder} disabled={busy} data-field="acp-name" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={styles.field}>
          <span>{t.command}</span>
          <Field value={command} placeholder={t.commandPlaceholder} spellCheck={false} disabled={busy} data-field="acp-command" onChange={(e) => setCommand(e.target.value)} />
          <span className={styles.hint}>{t.commandHint}</span>
        </label>
        <label className={styles.field}>
          <span>{t.env}</span>
          <TextArea rows={3} value={env} placeholder={t.envPlaceholder} spellCheck={false} disabled={busy} data-field="acp-env" onChange={(e) => setEnv(e.target.value)} />
          <span className={styles.hint}>{t.envHint}</span>
        </label>
      </div>
      {refused && (
        <div className={styles.failed}>
          <Refusal>{refused}</Refusal>
        </div>
      )}
      <DialogActions>
        <Button onClick={props.onClose}>{t.cancel}</Button>
        <Button variant="primary" disabled={busy || !name.trim() || !command.trim()} data-action="save-acp-agent" onClick={save}>
          {busy ? t.checking : agent ? t.save : t.saveNew}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
