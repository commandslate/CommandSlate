// Settings > Outside agents: the endpoint and its setup sheet,
// then every approved agent with its level, last use and Revoke, which hold
// from the agent's next call, then `slatectl` on the PATH (macOS and Linux).
// The engine reads and writes the agents file the app keeps (out1) and the
// PATH link (clipath1), and serves the endpoint while the workspace window
// hosts it (out2).
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { CliPathReply, OutsideAgent, OutsideAgentsReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { since } from "../../lib/time.ts";
import { ask, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import styles from "./OutsideAgentsSection.module.scss";
import { OUTSIDE_LEVELS, OutsideLevelPicker } from "./OutsideLevelPicker.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.outside;
const c = l10n.cliPath;

type Level = OutsideAgent["level"];

/** The name the commands add CommandSlate under. */
const SERVER_NAME = "commandslate";

/** The variable a Codex config reads a Settings token from. */
const TOKEN_ENV = "COMMANDSLATE_TOKEN";

const claudeAdd = (url: string, token?: string) =>
  `claude mcp add --transport http ${SERVER_NAME} ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ""}`;

const codexAdd = (url: string, withToken = false) => `codex mcp add ${SERVER_NAME} --url ${url}${withToken ? ` --bearer-token-env-var ${TOKEN_ENV}` : ""}`;

const CODEX_LOGIN = `codex mcp login ${SERVER_NAME}`;

/** Grok Build's `grok mcp add`: remote needs `--transport http`; it writes `~/.grok/config.toml`. */
const grokAdd = (url: string, token?: string) =>
  `grok mcp add --transport http ${SERVER_NAME} ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ""}`;const TRY_IT = "slatectl thread list";

/** The list is read again this often while the page is open, for last use and the endpoint. */
const REREAD_MS = 5000;

function Copyable(props: { text: string }) {
  return (
    <div className={styles.command}>
      <code>{props.text}</code>
      <CopyButton text={props.text} />
    </div>
  );
}

const Line = (props: { text: string }) => <p className={styles.line}>{props.text}</p>;

/** A token or a sign-in, when it was last used, and what it may start. */
function subtitle(agent: OutsideAgent): string {
  const last = agent.lastUsedAt ? since(Date.parse(agent.lastUsedAt)) : null;
  const used = last ? l10n.ago(last.unit, last.count) : null;
  const date = agent.expiresAt ? new Date(agent.expiresAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : null;
  const running = agent.started.filter((s) => s.running).length;
  return t.agentSubtitle({ expires: date, used, autonomy: agent.autonomy === "start" ? "start" : "propose", running, max: agent.maxRunning });
}

type Autonomy = OutsideAgent["autonomy"];

/** The budgets offered; the agent's own is added when it is not one of them. */
const RUNNING_CHOICES = [1, 2, 3, 5, 10];
const PER_DAY_CHOICES = [1, 3, 5, 10, 20, 50];

const budgetOptions = (choices: number[], current: number) =>
  [...new Set([...choices, current])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: t.budgetValue(n) }));

export function OutsideAgentsSection() {
  const [listed, setListed] = useState<OutsideAgentsReply | null>(null);
  const [cli, setCli] = useState<CliPathReply | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"setup" | "token" | "antigravity" | null>(null);
  const [railsOf, setRailsOf] = useState<string | null>(null);

  const reread = useCallback(() => {
    ask({ type: "outsideAgents" }, "outsideAgents").then(setListed, (e: Error) => setFailed(e.message));
  }, []);
  useEffect(() => {
    reread();
    ask({ type: "cliPath" }, "cliPath").then(setCli, (e: Error) => setFailed(e.message));
    const timer = window.setInterval(reread, REREAD_MS);
    return () => window.clearInterval(timer);
  }, [reread]);

  const change = (body: { action: "setLevel" | "revoke"; agentId: string; level?: Level }) =>
    ask({ type: "outsideAgentAction", ...body }, "outsideAgents").then(
      (next) => {
        setListed(next);
        setFailed(null);
      },
      (e: Error) => setFailed(e.message),
    );

  const url = listed?.endpoint ?? null;
  const agents = listed?.agents ?? [];
  return (
    <>
      <SettingGroup title={t.connectHeader}>
        <SettingRow name={t.endpoint} about={url ? t.endpointSubtitle : t.notRunning}>
          {url && (
            <div className={styles.endpoint}>
              <Copyable text={url} />
            </div>
          )}
        </SettingRow>
        <SettingRow name={t.setup} about={t.setupSubtitle}>
          <Button variant="quiet" aria-label={t.setup} data-action="outside-setup" onClick={() => setSheet("setup")}>
            <ChevronRight size={15} />
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup
        title={t.agentsHeader}
        action={
          listed && (
            <Button variant="quiet" data-action="outside-add-token" onClick={() => setSheet("token")}>
              {t.addToken}
            </Button>
          )
        }
      >
        {listed && agents.length === 0 && <SettingBlock about={t.noAgents} />}
        {agents.map((agent) => (
          <SettingRow key={agent.id} name={agent.name} about={subtitle(agent)}>
            <div className={styles.controls} data-outside-agent={agent.id}>
              <Select
                value={agent.level}
                label={t.level(agent.name)}
                options={OUTSIDE_LEVELS.map(({ value, label }) => ({ value, label }))}
                onChange={(level) => void change({ action: "setLevel", agentId: agent.id, level })}
              />
              <Button variant="quiet" data-action="outside-guardrails" aria-label={t.guardrailsOf(agent.name)} onClick={() => setRailsOf(agent.id)}>
                {t.guardrails}
              </Button>
              <Button variant="danger" data-action="outside-revoke" onClick={() => void change({ action: "revoke", agentId: agent.id })}>
                {t.revoke}
              </Button>
            </div>
          </SettingRow>
        ))}
      </SettingGroup>
      {railsOf !== null && agents.some((a) => a.id === railsOf) && (
        <GuardrailsDialog agent={agents.find((a) => a.id === railsOf)!} onListed={setListed} onClose={() => setRailsOf(null)} />
      )}
      {cli?.available && <CommandLineGroup status={cli} onStatus={setCli} />}
      {failed && <Refusal>{failed}</Refusal>}
      {sheet === "setup" && <SetupSheet url={url} onConnect={() => setSheet("antigravity")} onClose={() => setSheet(null)} />}
      {sheet === "antigravity" && <ConnectDialog onConnected={setListed} onClose={() => setSheet(null)} />}
      {sheet === "token" && (
        <TokenDialog
          url={url}
          onMinted={setListed}
          onClose={() => {
            setSheet(null);
            reread();
          }}
        />
      )}
    </>
  );
}

/** One agent's autonomy and budgets, the threads it started, and Stop all. Each change is written at once. */
function GuardrailsDialog(props: { agent: OutsideAgent; onListed: (listed: OutsideAgentsReply) => void; onClose: () => void }) {
  const { agent } = props;
  const [failed, setFailed] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const act = (body: { action: "setGuardrails" | "stopStarted"; autonomy?: Autonomy; maxRunning?: number; maxPerDay?: number }) =>
    ask({ type: "outsideAgentAction", agentId: agent.id, ...body }, "outsideAgents").then(
      (next) => {
        props.onListed(next);
        setFailed(null);
      },
      (e: Error) => setFailed(e.message),
    );
  const running = agent.started.filter((s) => s.running);
  return (
    <Dialog wide title={t.guardrailsTitle(agent.name)} onClose={props.onClose}>
      <div className={styles.sheet} data-outside-guardrails={agent.id}>
        <Line text={t.guardrailsIntro} />
        <label className={styles.field}>
          {t.autonomy}
          <Select
            value={agent.autonomy}
            label={t.autonomy}
            options={[
              { value: "propose", label: t.autonomyPropose },
              { value: "start", label: t.autonomyStart },
            ]}
            onChange={(autonomy) => void act({ action: "setGuardrails", autonomy: autonomy as Autonomy })}
          />
          <span>{agent.autonomy === "start" ? t.autonomyStartHint : t.autonomyProposeHint}</span>
        </label>
        <div className={styles.budgets}>
          <label className={styles.field}>
            {t.maxRunning}
            <Select
              value={String(agent.maxRunning)}
              label={t.maxRunning}
              options={budgetOptions(RUNNING_CHOICES, agent.maxRunning)}
              onChange={(n) => void act({ action: "setGuardrails", maxRunning: Number(n) })}
            />
          </label>
          <label className={styles.field}>
            {t.maxPerDay}
            <Select
              value={String(agent.maxPerDay)}
              label={t.maxPerDay}
              options={budgetOptions(PER_DAY_CHOICES, agent.maxPerDay)}
              onChange={(n) => void act({ action: "setGuardrails", maxPerDay: Number(n) })}
            />
          </label>
        </div>
        <div className={styles.startedHead}>
          <Line text={t.started} />
          {running.length > 0 && (
            <Button variant="danger" data-action="outside-stop-all" onClick={() => setStopping(true)}>
              {t.stopAll}
            </Button>
          )}
        </div>
        {agent.started.length === 0 ? (
          <Line text={t.startedNone} />
        ) : (
          <ul className={styles.started}>
            {agent.started.map((s) => {
              const ago = since(Date.parse(s.at));
              return (
                <li key={s.threadId} data-started-thread={s.threadId}>
                  <span className={styles.startedTitle}>{s.title || s.threadId}</span>
                  <span className={styles.startedMeta}>
                    {t.startedMeta(s.stopped ? "stopped" : s.running ? "running" : "done", l10n.ago(ago.unit, ago.count))}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {failed && <Refusal>{failed}</Refusal>}
      </div>
      <DialogActions>
        <Button variant="primary" onClick={props.onClose}>
          {t.done}
        </Button>
      </DialogActions>
      {stopping && (
        <Confirm
          title={t.stopAllTitle(agent.name)}
          body={t.stopAllMessage}
          action={t.stopAll}
          danger
          onClose={() => setStopping(false)}
          onConfirm={async () => {
            setStopping(false);
            await act({ action: "stopStarted" });
          }}
        />
      )}
    </Dialog>
  );
}

/** The endpoint's URL and the commands that add it. */
function SetupSheet(props: { url: string | null; onConnect: () => void; onClose: () => void }) {
  const { url } = props;
  return (
    <Dialog wide title={t.setupTitle} onClose={props.onClose}>
      <div className={styles.sheet}>
        <Line text={t.setupIntro} />
        {url === null ? (
          <Line text={t.notRunning} />
        ) : (
          <>
            <Copyable text={url} />
            <Line text={t.setupClaude} />
            <Copyable text={claudeAdd(url)} />
            <Line text={t.setupCodex} />
            <Copyable text={codexAdd(url)} />
            <Copyable text={CODEX_LOGIN} />
            <Line text={t.setupGrok} />
            <Copyable text={grokAdd(url)} />
            <Line text={t.setupAntigravity} />
            <div className={styles.connect}>
              <Button data-action="outside-connect-antigravity" onClick={props.onConnect}>
                {t.connectAntigravity}
              </Button>
            </div>
          </>
        )}
        <Line text={t.setupCli} />
        <Copyable text={TRY_IT} />
      </div>
      <DialogActions>
        <Button variant="primary" onClick={props.onClose}>
          {t.done}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Connects Antigravity: a token at a chosen level, written into its own MCP config by the engine, so nothing is copied or edited. */
function ConnectDialog(props: { onConnected: (listed: OutsideAgentsReply) => void; onClose: () => void }) {
  const [level, setLevel] = useState<Level>("ask");
  const [file, setFile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const connect = () => {
    setBusy(true);
    ask({ type: "outsideAgentAction", action: "connect", harness: "antigravity", level }, "outsideAgents").then(
      (next) => {
        props.onConnected(next);
        setFile(next.connected ?? null);
        setBusy(false);
      },
      (e: Error) => {
        setFailed(e.message);
        setBusy(false);
      },
    );
  };
  return (
    <Dialog wide title={t.connectTitle} onClose={props.onClose}>
      <div className={styles.sheet}>
        {file === null ? (
          <>
            <Line text={t.connectMessage} />
            <OutsideLevelPicker name="outside-connect-level" level={level} onChange={setLevel} />
          </>
        ) : (
          <>
            <Line text={t.connectedAt(file)} />
            <Line text={t.connectedNext} />
          </>
        )}
        {failed && <Refusal>{failed}</Refusal>}
      </div>
      <DialogActions>
        {file === null ? (
          <>
            <Button onClick={props.onClose}>{l10n.cancel}</Button>
            <Button variant="primary" disabled={busy} data-action="outside-connect" onClick={connect}>
              {t.connect}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={props.onClose}>
            {t.done}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** Mints a token at a chosen level and shows it, with the commands, once. */
function TokenDialog(props: { url: string | null; onMinted: (listed: OutsideAgentsReply) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [level, setLevel] = useState<Level>("read");
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const create = () => {
    // An empty name takes the placeholder's.
    const named = name.trim() || t.tokenNamePlaceholder;
    ask({ type: "outsideAgentAction", action: "mint", name: named, level }, "outsideAgents").then(
      (next) => {
        props.onMinted(next);
        setToken(next.token ?? null);
      },
      (e: Error) => setFailed(e.message),
    );
  };
  // The token is shown once: a click outside does not close it unseen.
  const close = () => {
    if (token === null) props.onClose();
  };
  const { url } = props;
  return (
    <Dialog wide title={t.tokenTitle} onClose={close}>
      <div className={styles.sheet}>
        {token === null ? (
          <>
            <Line text={t.tokenMessage} />
            <label className={styles.field}>
              {t.tokenName}
              <Field
                autoFocus
                value={name}
                placeholder={t.tokenNamePlaceholder}
                data-setting="outside-token-name"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && create()}
              />
            </label>
            <OutsideLevelPicker name="outside-level" level={level} onChange={setLevel} />
          </>
        ) : (
          <>
            <Line text={t.tokenShownOnce} />
            <Line text={t.tokenRaw} />
            <Copyable text={token} />
            {url !== null && (
              <>
                <Line text={t.tokenClaude} />
                <Copyable text={claudeAdd(url, token)} />
                <Line text={t.tokenCodex} />
                <Copyable text={`${TOKEN_ENV}=${token}`} />
                <Copyable text={codexAdd(url, true)} />
                <Line text={t.tokenGrok} />
                <Copyable text={grokAdd(url, token)} />
              </>
            )}
          </>
        )}
        {failed && <Refusal>{failed}</Refusal>}
      </div>
      <DialogActions>
        {token === null ? (
          <>
            <Button onClick={props.onClose}>{l10n.cancel}</Button>
            <Button variant="primary" data-action="outside-create-token" onClick={create}>
              {t.tokenCreate}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={props.onClose}>
            {t.done}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

type Shown = { title: string; lines: ({ line: string } | { command: string })[] };

/** How an install went, with any command the operator runs themselves. */
function installResult(reply: CliPathReply, mac: boolean): Shown {
  const path = reply.outcomePath ?? "";
  const dir = path ? path.slice(0, Math.max(path.lastIndexOf("/"), 0)) || "/" : "";
  const profile = mac ? "~/.zprofile" : "~/.profile";
  switch (reply.outcome) {
    case "installed":
      return { title: c.doneTitle, lines: [{ line: c.doneAt(dir) }, { command: TRY_IT }] };
    case "installedForUser":
      return {
        title: c.doneTitle,
        lines: [
          { line: c.doneUserHint(dir) },
          { command: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${profile}` },
          ...(reply.command ? [{ line: c.doneUserSudo }, { command: reply.command }] : []),
          { line: c.doneThenTry },
          { command: TRY_IT },
        ],
      };
    case "needsSudo":
      return { title: c.sudoTitle, lines: [{ line: c.sudo(dir) }, { command: reply.command ?? "" }] };
    case "otherBuildInTheWay":
      return { title: c.notDoneTitle, lines: [{ line: c.otherBuildDev }] };
    default:
      return { title: c.notDoneTitle, lines: [{ line: c.failed }] };
  }
}

/** The Command line tool group: `slatectl` on the PATH, with the button its state offers. */
function CommandLineGroup(props: { status: CliPathReply; onStatus: (reply: CliPathReply) => void }) {
  const { status } = props;
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // The PATH hint names the login profile each one's terminal reads.
  const mac = useStore((s) => s.machine?.platform === "darwin");

  const run = async (action: "install" | "uninstall", replaceForeign = false) => {
    setBusy(true);
    try {
      const reply = await ask({ type: "cliPathAction", action, replaceForeign }, "cliPath");
      props.onStatus(reply);
      setFailed(null);
      if (action === "uninstall") {
        if (reply.command) setShown({ title: c.uninstallSudoTitle, lines: [{ line: c.uninstallSudo }, { command: reply.command }] });
      } else if (reply.outcome === "foreignInTheWay") {
        setReplacing(reply.outcomePath ?? "");
      } else {
        setShown(installResult(reply, mac));
      }
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const button = (label: string, action: "install" | "uninstall") => (
    <Button key={label} variant="quiet" disabled={busy} data-action={`cli-path-${action}`} onClick={() => void run(action)}>
      {label}
    </Button>
  );

  const path = status.path ?? "";
  const about =
    status.state === "installed"
      ? c.installedAt(path)
      : status.state === "otherBuild"
        ? c.otherBuildAt(path)
        : status.state === "foreign"
          ? c.foreignAt(path)
          : c.notInstalled;
  const buttons =
    status.state === "notInstalled"
      ? [button(c.install, "install")]
      : status.state === "installed"
        ? [button(c.uninstall, "uninstall")]
        : status.state === "otherBuild"
          ? [button(c.repair, "install"), button(c.uninstall, "uninstall")]
          : status.state === "foreign"
            ? [button(c.replace, "install")]
            : [];
  return (
    <>
      <SettingGroup title={c.groupHeader}>
        <SettingRow name={c.rowTitle} about={about}>
          <div className={styles.controls}>{buttons}</div>
        </SettingRow>
        {failed && <Refusal>{failed}</Refusal>}
      </SettingGroup>
      {replacing !== null && (
        <Confirm
          title={c.replaceTitle}
          body={c.replaceMessage(replacing)}
          action={c.replace}
          danger
          onClose={() => setReplacing(null)}
          onConfirm={async () => {
            setReplacing(null);
            await run("install", true);
          }}
        />
      )}
      {shown && (
        <Dialog wide title={shown.title} onClose={() => setShown(null)}>
          <div className={styles.sheet}>
            {shown.lines.map((each, i) => ("line" in each ? <Line key={i} text={each.line} /> : <Copyable key={i} text={each.command} />))}
          </div>
          <DialogActions>
            <Button variant="primary" onClick={() => setShown(null)}>
              {t.done}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
