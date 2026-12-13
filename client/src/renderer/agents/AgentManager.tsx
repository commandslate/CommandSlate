// Claude Code's project agents, as the Agents dialog: each agent with
// its model, and Create agent, which writes `.claude/agents/<name>.md` in
// one of the workspace's folders. A running Claude chat starts again once
// its turn is done when the folder is new to it.
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../l10n.ts";
import { createAgent, loadAgents, reloadChat, type AgentListing } from "../mcp/_lib/mcp.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogActions } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { Select } from "../ui/Select.tsx";
import { TextArea } from "../ui/TextArea.tsx";
import { Refusal } from "../ui/Text.tsx";
import styles from "./AgentManager.module.scss";

const NAME = /^[a-z][a-z0-9-]*$/;
const INHERIT = "inherit";

export function AgentManager(props: { onClose: () => void }) {
  const [listed, setListed] = useState<AgentListing | null>(null);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    loadAgents().then(setListed, (e: Error) => setFailed(e.message));
  }, []);

  if (creating && listed) {
    return (
      <AgentForm
        listed={listed}
        onCreated={(next) => {
          setListed(next);
          setCreating(false);
          if (next.createdAgentsDir) void reloadChat();
        }}
        onClose={() => setCreating(false)}
      />
    );
  }

  const agents = listed?.agents ?? [];
  return (
    <Dialog
      title={l10n.agents.titleCount(agents.length)}
      onClose={props.onClose}
      actions={
        <Button variant="primary" data-action="agent-create" disabled={!listed || listed.projects.length === 0} onClick={() => setCreating(true)}>
          <Plus size={14} /> {l10n.agents.create}
        </Button>
      }
    >
      <div className={styles.list} data-panel="agents">
        {listed && agents.length === 0 && <p className={styles.empty}>{listed.projects.length === 0 ? l10n.agents.noProjects : l10n.agents.empty}</p>}
        {agents.map((a) => (
          <div key={a.name} className={styles.row} data-agent={a.name}>
            <div className={styles.head}>
              <span className={styles.name}>{a.name}</span>
              <span className={styles.chip}>{a.model || l10n.agents.inherit}</span>
            </div>
            {a.description && <p className={styles.description}>{a.description}</p>}
          </div>
        ))}
      </div>
      {failed && <Refusal>{failed}</Refusal>}
    </Dialog>
  );
}

function AgentForm(props: { listed: AgentListing; onCreated: (next: AgentListing) => void; onClose: () => void }) {
  const { listed } = props;
  const [name, setName] = useState("");
  const [folder, setFolder] = useState(listed.projects[0]?.path ?? "");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState(INHERIT);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const trimmed = name.trim();
  const taken = listed.agents.some((a) => a.name === trimmed && a.folder === folder);
  const blocked = !trimmed
    ? l10n.agents.nameRequired
    : !NAME.test(trimmed)
      ? l10n.agents.nameShape
      : taken
        ? l10n.agents.nameTaken(trimmed)
        : !description.trim()
          ? l10n.agents.describe
          : !prompt.trim()
            ? l10n.agents.givePrompt
            : null;

  const create = async () => {
    setBusy(true);
    try {
      props.onCreated(await createAgent({ folder, name: trimmed, description: description.trim(), model: model === INHERIT ? undefined : model, prompt }));
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog wide title={l10n.agents.create} onClose={props.onClose}>
      <div className={styles.form} data-panel="agent-form">
        <label className={styles.field}>
          <span>{l10n.agents.name}</span>
          <Field autoFocus value={name} placeholder="code-reviewer" data-field="agent-name" onChange={(e) => setName(e.target.value)} />
          <span className={styles.hint}>{l10n.agents.nameHint}</span>
        </label>
        <label className={styles.field}>
          <span>{l10n.agents.project}</span>
          <Select label={l10n.agents.project} value={folder} options={listed.projects.map((p) => ({ value: p.path, label: p.leaf }))} onChange={setFolder} />
        </label>
        <label className={styles.field}>
          <span>{l10n.agents.whenToUse}</span>
          <TextArea rows={2} value={description} placeholder={l10n.agents.whenPlaceholder} data-field="agent-description" onChange={(e) => setDescription(e.target.value)} />
          <span className={styles.hint}>{l10n.agents.whenHint}</span>
        </label>
        <label className={styles.field}>
          <span>{l10n.agents.model}</span>
          <Select
            label={l10n.agents.model}
            value={model}
            options={[{ value: INHERIT, label: l10n.agents.inheritDefault }, ...listed.models.map((m) => ({ value: m, label: m }))]}
            onChange={setModel}
          />
        </label>
        <label className={styles.field}>
          <span>{l10n.agents.prompt}</span>
          <TextArea rows={8} value={prompt} placeholder={l10n.agents.promptPlaceholder} data-field="agent-prompt" onChange={(e) => setPrompt(e.target.value)} />
        </label>
      </div>
      {(failed ?? (trimmed && blocked)) && <Refusal>{failed ?? blocked}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.agents.cancel}</Button>
        <Button variant="primary" disabled={busy || blocked !== null} data-action="agent-save" onClick={() => void create()}>
          {l10n.agents.createButton}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
