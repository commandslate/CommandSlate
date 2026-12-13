// Add or edit one MCP server by hand: a name and an id
// (fixed once made), a command with its arguments and environment, or a
// URL with its headers, and the agents it is given to. A token is kept by
// the desktop app only, so none is typed here.
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { saveMcp, type McpListing, type McpServer } from "../_lib/mcp.ts";
import styles from "./McpServerForm.module.scss";

type Transport = "stdio" | "http" | "sse";

/** `NAME=value` or `Name: value` lines to a map; a line without its mark is skipped. */
function pairs(text: string, mark: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(mark);
    if (at <= 0) continue;
    out[line.slice(0, at).trim()] = line.slice(at + mark.length).trim();
  }
  return out;
}

const lines = (map: Record<string, string>, mark: string) =>
  Object.entries(map)
    .map(([k, v]) => `${k}${mark}${v}`)
    .join("\n");

/** A name to an id: lowercase words joined by hyphens. */
const idFor = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function McpServerForm(props: { server: McpServer | null; onSaved: (next: McpListing) => void; onClose: () => void }) {
  const s = props.server;
  const providers = useStore((st) => st.providers);
  const [name, setName] = useState(s?.name ?? "");
  const [id, setId] = useState(s?.id ?? "");
  const [idTouched, setIdTouched] = useState(s !== null);
  const [transport, setTransport] = useState<Transport>(s?.transport ?? "stdio");
  const [command, setCommand] = useState(s?.command ?? "");
  const [args, setArgs] = useState((s?.args ?? []).join("\n"));
  const [env, setEnv] = useState(lines(s?.env ?? {}, "="));
  const [url, setUrl] = useState(s?.url ?? "");
  const [headers, setHeaders] = useState(lines(s?.headers ?? {}, ": "));
  const [wiring, setWiring] = useState<"all" | string[]>(s?.wiring ?? "all");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const given = (provider: string) => wiring === "all" || wiring.includes(provider);
  const give = (provider: string, on: boolean) => {
    const now = wiring === "all" ? providers.map((p) => p.id) : wiring;
    const next = on ? [...new Set([...now, provider])] : now.filter((p) => p !== provider);
    setWiring(providers.every((p) => next.includes(p.id)) ? "all" : next);
  };

  const save = async () => {
    setBusy(true);
    try {
      const remote = transport !== "stdio";
      props.onSaved(
        await saveMcp({
          id: id.trim(),
          isNew: s === null,
          folderKey: s?.folderKey ?? null,
          name: name.trim(),
          transport,
          command: remote ? undefined : command.trim(),
          args: remote ? undefined : args.split("\n").map((a) => a.trim()).filter(Boolean),
          env: remote ? undefined : pairs(env, "="),
          url: remote ? url.trim() : undefined,
          headers: remote ? pairs(headers, ":") : undefined,
          wiring,
        }),
      );
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog wide title={s ? l10n.mcp.formEdit : l10n.mcp.formAdd} onClose={props.onClose}>
      <div className={styles.form} data-panel="mcp-form">
        <label className={styles.field}>
          <span>{l10n.mcp.name}</span>
          <Field
            autoFocus
            value={name}
            placeholder={l10n.mcp.namePlaceholder}
            data-field="mcp-name"
            onChange={(e) => {
              setName(e.target.value);
              if (!idTouched) setId(idFor(e.target.value));
            }}
          />
        </label>
        <label className={styles.field}>
          <span>{l10n.mcp.id}</span>
          <Field
            value={id}
            disabled={s !== null}
            data-field="mcp-id"
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
          />
          <span className={styles.hint}>{s ? l10n.mcp.idFixed : l10n.mcp.idHint}</span>
        </label>
        <label className={styles.field}>
          <span>{l10n.mcp.transport}</span>
          <Select<Transport>
            label={l10n.mcp.transport}
            value={transport}
            options={(["stdio", "http", "sse"] as const).map((t) => ({ value: t, label: l10n.mcp.transports[t]! }))}
            onChange={setTransport}
          />
        </label>
        {transport === "stdio" ? (
          <>
            <label className={styles.field}>
              <span>{l10n.mcp.command}</span>
              <Field value={command} placeholder="npx" data-field="mcp-command" onChange={(e) => setCommand(e.target.value)} />
            </label>
            <label className={styles.field}>
              <span>{l10n.mcp.args}</span>
              <TextArea value={args} data-field="mcp-args" onChange={(e) => setArgs(e.target.value)} />
            </label>
            <label className={styles.field}>
              <span>{l10n.mcp.env}</span>
              <TextArea value={env} data-field="mcp-env" onChange={(e) => setEnv(e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <label className={styles.field}>
              <span>{l10n.mcp.url}</span>
              <Field value={url} placeholder="https://" data-field="mcp-url" onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label className={styles.field}>
              <span>{l10n.mcp.headers}</span>
              <TextArea value={headers} data-field="mcp-headers" onChange={(e) => setHeaders(e.target.value)} />
            </label>
          </>
        )}
        <div className={styles.field}>
          <span>{l10n.mcp.agentsFor}</span>
          <div className={styles.agents}>
            {providers.map((p) => (
              <Checkbox key={p.id} checked={given(p.id)} data-action={`mcp-wire-${p.id}`} onChange={(on) => give(p.id, on)}>
                {p.name}
              </Checkbox>
            ))}
          </div>
        </div>
      </div>
      {failed && <Refusal>{failed}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.mcp.cancel}</Button>
        <Button variant="primary" disabled={busy || !id.trim()} data-action="mcp-save" onClick={() => void save()}>
          {s ? l10n.mcp.save : l10n.mcp.add}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
