// The MCP server catalogue: each known server with its badge
// and whether it is added; one opens to what it needs and why, a host field
// for a self-managed one, and Add to workspace.
import { ChevronRight, ExternalLink } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { addFromCatalog, type McpListing, type McpTile } from "../_lib/mcp.ts";
import styles from "./McpCatalogue.module.scss";

export function McpCatalogue(props: { listed: McpListing; onAdded: (next: McpListing) => void; onClose: () => void }) {
  const [open, setOpen] = useState<McpTile | null>(null);
  const added = (tile: McpTile) => props.listed.servers.some((s) => s.catalogId === tile.id);

  if (open) return <TileSheet tile={open} added={added(open)} onAdded={props.onAdded} onBack={() => setOpen(null)} />;
  return (
    <Dialog title={l10n.mcp.catalogue} onClose={props.onClose}>
      <div className={styles.tiles} data-panel="mcp-catalogue">
        {props.listed.catalog.map((tile) => (
          <button key={tile.id} className={styles.tile} data-tile={tile.id} onClick={() => setOpen(tile)}>
            <span className={styles.name}>{tile.name}</span>
            {tile.badge && <span className={styles.badge}>{tile.badge}</span>}
            {added(tile) && <span className={styles.added}>{l10n.mcp.added}</span>}
            <ChevronRight size={14} className={styles.chevron} />
          </button>
        ))}
      </div>
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.mcp.close}</Button>
      </DialogActions>
    </Dialog>
  );
}

function TileSheet(props: { tile: McpTile; added: boolean; onAdded: (next: McpListing) => void; onBack: () => void }) {
  const { tile } = props;
  const [host, setHost] = useState(tile.defaultHost ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const runtime = tile.runtime ? l10n.mcp.runtimes[tile.runtime] ?? tile.runtime : null;

  const add = async () => {
    setBusy(true);
    try {
      props.onAdded(await addFromCatalog(tile.id, tile.hostSlot ? host : undefined));
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog title={tile.name} onClose={props.onBack}>
      <div className={styles.sheet} data-panel="mcp-tile">
        <p className={styles.blurb}>{tile.blurb}</p>
        <code className={styles.where}>{tile.command ? [tile.command, ...tile.args].join(" ") : tile.url}</code>
        {runtime && <p className={styles.notice}>{l10n.mcp.runtime(runtime)}</p>}
        {tile.hostSlot && (
          <label className={styles.field}>
            <span>{l10n.mcp.host}</span>
            <Field value={host} placeholder={tile.defaultHost ?? ""} onChange={(e) => setHost(e.target.value)} />
            <span className={styles.hint}>{l10n.mcp.hostHint}</span>
          </label>
        )}
        <ul className={styles.notes}>
          {tile.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        {props.added && <p className={styles.notice}>{l10n.mcp.alreadyAdded}</p>}
        {tile.docsUrl && (
          <a className={styles.docs} href={tile.docsUrl} target="_blank" rel="noreferrer">
            <ExternalLink size={13} /> {l10n.mcp.docs}
          </a>
        )}
      </div>
      {failed && <Refusal>{failed}</Refusal>}
      <DialogActions>
        <Button onClick={props.onBack}>{l10n.mcp.back}</Button>
        <Button variant="primary" disabled={busy} data-action="mcp-add-tile" onClick={() => void add()}>
          {busy ? l10n.mcp.adding : l10n.mcp.addToWorkspace}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
