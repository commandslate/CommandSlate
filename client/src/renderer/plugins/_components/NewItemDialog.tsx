// A new work item: the account (when more than one), where it goes, title,
// description, priority (where the account takes one) and the labels there.
// What it offers is asked of the plugin as it is filled: `teams` (the accounts,
// each {id, name, label, kind, priority, teams[{id, key, name}], error}),
// `labels` {connectionId, teamId} and `defaultTeam` {connectionId}. Create
// sends `create` {connectionId, teamId, title, description, priority,
// labelIds}; Cancel sends `close`. `initial` fills it to begin with. A word keyed `<key>.<kind>` wins over
// `<key>` for an account of that kind.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useState } from "react";

import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { MarkdownEditor } from "../../ui/MarkdownEditor.tsx";
import { Select } from "../../ui/Select.tsx";
import { Note, Refusal, Spacer } from "../../ui/Text.tsx";
import { NewItemDialogApi } from "../_lib/pageApis.ts";
import { fill, usePage } from "../_lib/pageContext.ts";
import styles from "./NewItemDialog.module.scss";

type Team = { id: string; key: string; name: string };
type Account = { id: string; name: string; label: string; kind?: string; priority?: boolean; teams?: Team[]; error?: boolean };
type Label = { id: string; name: string };

type Initial = { connectionId?: string; teamId?: string; title?: string; description?: string; priority?: number; labelNames?: string[] };

function Form(props: { priorities: string[]; strings: Record<string, string>; initial?: Initial }) {
  const { emit, request } = usePage();
  const initial = props.initial;
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [priority, setPriority] = useState(String(Math.min(initial?.priority ?? 0, Math.max(0, props.priorities.length - 1))));
  const [labels, setLabels] = useState<Label[] | "reading" | "failed">([]);
  const [picked, setPicked] = useState<string[]>([]);
  /** The initial labels, by name, until the first team's labels are read. */
  const [wantLabels, setWantLabels] = useState(initial?.labelNames ?? []);

  useEffect(() => {
    let current = true;
    request("teams").then(
      (all) => {
        if (!current) return;
        const list = Array.isArray(all) ? (all as Account[]) : [];
        setAccounts(list);
        const first = list.find((a) => a.id === initial?.connectionId) ?? list[0];
        if (first) pick(first, first.id === initial?.connectionId ? initial?.teamId : undefined);
      },
      (e: Error) => current && setFailed(e.message),
    );
    return () => {
      current = false;
    };
    // Read once, when the dialog opens.
  }, []);

  useEffect(() => {
    setPicked([]);
    if (!connectionId || !teamId) return setLabels([]);
    let current = true;
    setLabels("reading");
    request("labels", { connectionId, teamId }).then(
      (read) => {
        if (!current) return;
        const list = Array.isArray(read) ? (read as Label[]) : [];
        setLabels(list);
        if (wantLabels.length) {
          const names = wantLabels.map((n) => n.toLowerCase());
          setPicked(list.filter((l) => names.includes(l.name.toLowerCase())).map((l) => l.id));
          setWantLabels([]);
        }
      },
      () => current && setLabels("failed"),
    );
    return () => {
      current = false;
    };
  }, [connectionId, teamId]);

  /** [a] with [teamId] when it has it, else its remembered team, else its only one. */
  const pick = (a: Account, wanted?: string) => {
    setConnectionId(a.id);
    const teams = a.teams ?? [];
    if (wanted && teams.some((t) => t.id === wanted)) return setTeamId(wanted);
    setTeamId(teams.length === 1 ? teams[0]!.id : "");
    request("defaultTeam", { connectionId: a.id }).then(
      (remembered) => typeof remembered === "string" && teams.some((t) => t.id === remembered) && setTeamId((now) => (now === "" ? remembered : now)),
      () => undefined,
    );
  };

  const account = accounts?.find((a) => a.id === connectionId);
  const provider = account?.name ?? "";
  const kind = account?.kind ?? "team";
  const w = (key: string, vars: Record<string, string> = {}) => fill(props.strings[`${key}.${kind}`] ?? props.strings[key] ?? "", { provider, ...vars });
  const teams = account?.teams ?? [];
  const takesPriority = account?.priority !== false;
  const ready = account !== undefined && teamId !== "" && title.trim() !== "";
  const close = () => emit("close");
  const create = () =>
    emit("create", {
      connectionId,
      teamId,
      title: title.trim(),
      description,
      priority: takesPriority ? Number(priority) : 0,
      labelIds: Array.isArray(labels) ? picked.filter((id) => labels.some((l) => l.id === id)) : [],
    });

  return (
    <Dialog title={provider ? w("dialogTitle") : w("newItem")} onClose={close} wide>
      {accounts === null && !failed && <Note>{w("loading")}</Note>}
      {failed && <Refusal>{failed}</Refusal>}
      {accounts !== null && accounts.length === 0 && <Refusal>{w("noTracker")}</Refusal>}
      {accounts !== null && accounts.length > 1 && (
        <>
          <Eyebrow>{w("account")}</Eyebrow>
          <Select
            label={w("account")}
            value={connectionId}
            options={accounts.map((a) => ({ value: a.id, label: fill(props.strings.accountOption, { provider: a.name, label: a.label }) }))}
            onChange={(id) => {
              const a = accounts.find((x) => x.id === id);
              if (a) pick(a);
            }}
          />
        </>
      )}
      <Eyebrow>{w("title")}</Eyebrow>
      <Field value={title} aria-label={w("title")} data-action="issue-title" autoFocus onChange={(e) => setTitle(e.target.value)} />
      <Eyebrow>{w("description")}</Eyebrow>
      <MarkdownEditor rows={8} value={description} placeholder={w("descriptionHint")} data-action="issue-description" onChange={setDescription} />
      {account && (
        <>
          <Eyebrow>{w("team")}</Eyebrow>
          {account.error ? (
            <Refusal>{w("loadFailed")}</Refusal>
          ) : teams.length === 0 ? (
            <Refusal>{w("noTeams")}</Refusal>
          ) : (
            <Select
              label={w("pickTeam")}
              value={teamId}
              options={[...(teamId ? [] : [{ value: "", label: w("pickTeam") }]), ...teams.map((t) => ({ value: t.id, label: t.key === t.name ? t.key : `${t.key} · ${t.name}` }))]}
              onChange={setTeamId}
            />
          )}
        </>
      )}
      <Eyebrow>{w("priority")}</Eyebrow>
      {account && !takesPriority ? (
        <Note>{w("noPriority")}</Note>
      ) : (
        <Select label={w("priority")} value={priority} options={props.priorities.map((label, i) => ({ value: String(i), label }))} onChange={setPriority} />
      )}
      {teamId && (
        <>
          <Eyebrow>{w("labels")}</Eyebrow>
          {labels === "reading" ? (
            <Note>{w("loading")}</Note>
          ) : labels === "failed" ? (
            <Note>{w("labelsFailed")}</Note>
          ) : labels.length === 0 ? (
            <Note>{w("noLabels")}</Note>
          ) : (
            <>
              <div className={styles.labels} data-part="issue-labels">
                {labels.map((label) => (
                  <Checkbox key={label.id} checked={picked.includes(label.id)} onChange={(on) => setPicked((now) => (on ? [...now, label.id] : now.filter((id) => id !== label.id)))}>
                    {label.name}
                  </Checkbox>
                ))}
              </div>
              <Note>{w("labelsHint")}</Note>
            </>
          )}
        </>
      )}
      <DialogActions>
        {title.trim() === "" && <Note>{w("titleRequired")}</Note>}
        <Spacer />
        <Button onClick={close}>{w("cancel")}</Button>
        <Button variant="primary" data-action="create-issue" disabled={!ready} onClick={create}>
          {w("create")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export const PluginNewItemDialog = createComponentImplementation(NewItemDialogApi, ({ props }) => <Form priorities={props.priorities} strings={props.strings} initial={props.initial} />);
