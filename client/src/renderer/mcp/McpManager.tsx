// The MCP servers dialog: CommandSlateMCP, always there, then
// the workspace's own servers, each switched on or off, edited or removed;
// more come from the catalogue or are typed in. A change reaches the open
// thread's chat once its turn is done.
import { Pencil, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../l10n.ts";
import { leaf } from "../lib/paths.ts";
import { providerName } from "../providers/providers.ts";
import { useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Switch } from "../ui/Switch.tsx";
import { Refusal } from "../ui/Text.tsx";
import { McpCatalogue } from "./_components/McpCatalogue.tsx";
import { McpServerForm } from "./_components/McpServerForm.tsx";
import { loadMcp, reloadChat, removeMcp, setMcpEnabled, type McpListing, type McpServer } from "./_lib/mcp.ts";
import styles from "./McpManager.module.scss";

type Step ={ kind: "list" } | { kind: "catalogue" } | { kind: "form"; server: McpServer | null };

export function McpManager(props: { onClose: () => void; startAt?: "catalogue" }) {
  const [listed, setListed] = useState<McpListing | null>(null);
  const [step, setStep] = useState<Step>({ kind: props.startAt ?? "list" } as Step);
  const [removing, setRemoving] = useState<McpServer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const providers = useStore((s) => s.providers);

  useEffect(() => {
    loadMcp().then(setListed, (e: Error) => setFailed(e.message));
  }, []);

  // Every change lands in the listing and reaches the open chat.
  const changed = async (run: () => Promise<McpListing>) => {
    try {
      setListed(await run());
      setFailed(null);
      void reloadChat();
      return true;
    } catch (e) {
      setFailed((e as Error).message);
      return false;
    }
  };

  if (step.kind === "catalogue" && listed) {
    return (
      <McpCatalogue
        listed={listed}
        onAdded={(next) => {
          setListed(next);
          void reloadChat();
          setStep({ kind: "list" });
        }}
        onClose={() => (props.startAt === "catalogue" ? props.onClose() : setStep({ kind: "list" }))}
      />
    );
  }
  if (step.kind === "form") {
    return (
      <McpServerForm
        server={step.server}
        onSaved={(next) => {
          setListed(next);
          void reloadChat();
          setStep({ kind: "list" });
        }}
        onClose={() => setStep({ kind: "list" })}
      />
    );
  }

  const servers = listed?.servers ?? [];
  const discovered = listed?.discovered ?? [];
  const others = servers.length + discovered.length;
  const pinned = 1;
  return (
    <Dialog
      wide
      title={others + pinned > 1 ? l10n.mcp.titleCount(others + pinned) : l10n.mcp.title}
      onClose={props.onClose}
      actions={
        <>
          <Button data-action="mcp-add-manually" onClick={() => setStep({ kind: "form", server: null })}>
            {l10n.mcp.addManually}
          </Button>
          <Button variant="primary" data-action="mcp-catalogue" disabled={!listed} onClick={() => setStep({ kind: "catalogue" })}>
            <Plus size={14} /> {l10n.mcp.addFromCatalogue}
          </Button>
        </>
      }
    >
      <div className={styles.list} data-panel="mcp-servers">
        <div className={styles.row}>
          <Server size={16} className={styles.mark} />
          <div className={styles.lines}>
            <span className={styles.name}>CommandSlateMCP</span>
            <span className={styles.note}>{l10n.mcp.builtIn}</span>
          </div>
        </div>
        {listed && others === 0 && <p className={styles.empty}>{l10n.mcp.empty}</p>}
        {servers.map((s) => (
          <div key={`${s.id}#${s.folderKey ?? ""}`} className={styles.row} data-server={s.id}>
            <Server size={16} className={styles.mark} />
            <div className={styles.lines}>
              <span className={styles.name}>
                {s.name}
                <span className={styles.chip}>{s.folderKey ? l10n.mcp.folderScope(leaf(s.folderKey)) : l10n.mcp.workspaceScope}</span>
                {s.wiring !== "all" && (
                  <span className={styles.chip}>{s.wiring.length === 0 ? l10n.mcp.wiredNowhere : l10n.mcp.panesOnly(s.wiring.map((id) => providerName(providers, id)).join(", "))}</span>
                )}
              </span>
              <span className={styles.note}>{s.transport === "stdio" ? [s.command, ...s.args].join(" ") : s.url}</span>
              {s.claudeCodeSignIn && <span className={styles.note}>{l10n.mcp.signsInWithClaudeCode}</span>}
              {s.hasSecrets && <span className={styles.note}>{l10n.mcp.secretsInApp}</span>}
            </div>
            <Switch on={s.enabled} label={l10n.mcp.enabled(s.name)} data-setting={`mcp-${s.id}`} onChange={(on) => void changed(() => setMcpEnabled(s, on))} />
            <IconButton title={l10n.mcp.edit} data-action="mcp-edit" onClick={() => setStep({ kind: "form", server: s })}>
              <Pencil size={14} />
            </IconButton>
            <IconButton title={l10n.mcp.remove} data-action="mcp-remove" onClick={() => setRemoving(s)}>
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
        {/* What the folders declare: shown, and wired into chats only while the workspace says so. */}
        {discovered.map((s) => (
          <div key={`discovered#${s.name}`} className={styles.row} data-discovered={s.name}>
            <Server size={16} className={styles.mark} />
            <div className={styles.lines}>
              <span className={styles.name}>
                {s.name}
                <span className={styles.chip}>{s.folderName}</span>
                <span className={styles.chip}>{l10n.mcp.discovered}</span>
              </span>
              <span className={styles.note} title={s.sourcePath}>
                {s.summary}
              </span>
              {!listed?.workspaceServersWired && <span className={styles.note}>{l10n.mcp.discoveredButNotWired}</span>}
            </div>
          </div>
        ))}
      </div>
      {failed && <Refusal>{failed}</Refusal>}
      {removing && (
        <Confirm
          title={l10n.mcp.removeTitle(removing.name)}
          body={l10n.mcp.removeBody}
          action={l10n.mcp.remove}
          danger
          onConfirm={async () => {
            const next = await removeMcp(removing);
            setListed(next);
            void reloadChat();
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </Dialog>
  );
}
