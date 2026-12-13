import { ExternalLink, RefreshCw, Rocket } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { openPage } from "../../ci/ci.ts";
import { since } from "../../lib/time.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import {
  deployInstall,
  deployLogin,
  deployLogout,
  deployPreview,
  deployProduction,
  deploySetUp,
  readDeployAccount,
  readDeployStatus,
  recordUrl,
  setDeployPlugin,
  setDeploySecret,
  type DeployAccount,
  type Deployed,
  type DeployRecord,
  type DeployRepo,
  type DeployStatus,
  type DeployTarget,
} from "../deploy.ts";
import styles from "./Deploy.module.scss";
import { LogsDialog, ProductionDialog, SecretDialog } from "./DeployDialogs.tsx";
import { Section } from "./Section.tsx";

/** How many of a target's records the section lists. */
const SHOWN = 5;

/** What the last action said: the CLI's words, where it went live, its last lines when it failed. */
type Said = { ok: boolean; message: string; url?: string; log?: string };

type Asking = { kind: "production" | "logs" | "secret"; repo: DeployRepo };

const ago = (at: string | undefined) => {
  const when = at ? Date.parse(at) : NaN;
  if (Number.isNaN(when)) return "";
  const { unit, count } = since(when);
  return l10n.ago(unit, count);
};

/** One preview or production deploy: where it came from, when, and a link to it. */
function RecordRow(props: { record: DeployRecord }) {
  const { record } = props;
  const url = recordUrl(record);
  const who = !record.by || record.by === "operator" ? l10n.deploy.operator : record.by;
  return (
    <div className={styles.record} data-deploy-record={record.project}>
      <span className={styles.recordName}>{record.branch ? l10n.deploy.repoBranch(record.project, record.branch) : record.project}</span>
      <span className={styles.quiet}>{l10n.deploy.by(who, ago(record.at))}</span>
      {url && (
        <IconButton title={url} data-action="open-deploy" onClick={() => openPage(url)}>
          <ExternalLink size={13} />
        </IconButton>
      )}
    </div>
  );
}

/** Who the target's CLI is signed in as, with sign in, sign out and install. */
function Account(props: { target: DeployTarget; dir: string | undefined; npm: boolean; busy: boolean; onAct: (work: () => Promise<Deployed>) => Promise<void> }) {
  const { target, dir } = props;
  const [account, setAccount] = useState<DeployAccount | null>(null);
  const [checking, setChecking] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  // An npx fallback would download the CLI just to ask, so that waits on a click.
  const auto = !!target.cli && target.cli.source !== "npx";

  const check = useCallback(async () => {
    if (!dir) return;
    setChecking(true);
    try {
      setAccount(await readDeployAccount(target.id, dir));
    } catch (e) {
      setAccount({ target: target.id, loggedIn: false, error: (e as Error).message });
    } finally {
      setChecking(false);
    }
  }, [target.id, dir]);

  useEffect(() => {
    if (auto) void check();
  }, [auto, check]);

  const act = async (work: () => Promise<Deployed>) => {
    await props.onAct(work);
    await check();
  };

  const installs = props.npm && (
    <>
      <Button variant="subtle" disabled={props.busy} title={l10n.deploy.installHint} data-action="deploy-install" onClick={() => void act(() => deployInstall(target.id, dir, false))}>
        {l10n.deploy.install}
      </Button>
      {dir && (
        <Button variant="quiet" disabled={props.busy} title={l10n.deploy.installIntoRepoHint} data-action="deploy-install-repo" onClick={() => void act(() => deployInstall(target.id, dir, true))}>
          {l10n.deploy.installIntoRepo}
        </Button>
      )}
    </>
  );

  if (!target.cli || account?.installed === false) {
    return (
      <div className={styles.account} data-deploy-account="missing">
        <span className={styles.quiet}>{l10n.deploy.noCli(target.bin)}</span>
        {installs}
      </div>
    );
  }
  if (!account) {
    return (
      <div className={styles.account} data-deploy-account="unknown">
        {checking ? (
          <span className={styles.quiet}>{l10n.deploy.checking}</span>
        ) : (
          <>
            {!auto && <span className={styles.quiet}>{l10n.deploy.viaNpx(target.bin)}</span>}
            <Button variant="quiet" disabled={!dir} data-action="deploy-check" onClick={() => void check()}>
              {l10n.deploy.checkSignIn}
            </Button>
            {!auto && installs}
          </>
        )}
      </div>
    );
  }
  return (
    <div className={styles.account} data-deploy-account={account.loggedIn ? "in" : "out"}>
      <span className={styles.who} title={account.detail}>
        {account.loggedIn ? l10n.deploy.signedInAs(account.who ?? target.label) : l10n.deploy.signedOut}
      </span>
      <span className={styles.quiet}>{l10n.deploy.cliFrom[target.cli.source]}</span>
      {dir &&
        (account.loggedIn ? (
          <Button variant="quiet" disabled={props.busy} data-action="deploy-logout" onClick={() => void act(() => deployLogout(target.id, dir))}>
            {l10n.deploy.signOut}
          </Button>
        ) : (
          <Button
            variant="subtle"
            disabled={props.busy}
            data-action="deploy-login"
            onClick={() => {
              setSigningIn(true);
              void act(() => deployLogin(target.id, dir)).finally(() => setSigningIn(false));
            }}
          >
            {signingIn ? l10n.deploy.signingIn : l10n.deploy.signIn}
          </Button>
        ))}
      {account.error && <Refusal>{account.error}</Refusal>}
    </div>
  );
}

/** One checkout the target deploys: what it found there and the ways to ship it. */
function RepoRow(props: { target: DeployTarget; repo: DeployRepo; busy: boolean; onPreview: () => void; onAsk: (kind: Asking["kind"]) => void }) {
  const { repo } = props;
  const d = repo.detection;
  const branch = repo.branch ?? l10n.detached;
  return (
    <div className={styles.repo} data-deploy-repo={repo.repo}>
      <div className={styles.repoHead}>
        <span className={styles.repoName}>{d?.project ?? repo.repo}</span>
        <span className={styles.quiet}>{l10n.deploy.repoBranch(repo.repo, branch)}</span>
      </div>
      {d && <span className={styles.summary}>{d.summary}</span>}
      {d?.problem && <Refusal>{d.problem}</Refusal>}
      {!d?.problem && d?.previewBlocker && <Note>{d.previewBlocker}</Note>}
      <div className={styles.buttons}>
        <Button
          variant="subtle"
          disabled={props.busy || !!d?.problem || !!d?.previewBlocker || !repo.branch}
          title={l10n.deploy.previewHint(branch)}
          data-action="deploy-preview"
          onClick={props.onPreview}
        >
          <Rocket size={13} />
          {l10n.deploy.preview}
        </Button>
        <Button variant="quiet" disabled={props.busy || !!d?.problem} title={l10n.deploy.productionHint} data-action="deploy-production" onClick={() => props.onAsk("production")}>
          {l10n.deploy.production}
        </Button>
        <Button variant="quiet" disabled={!d?.project} data-action="deploy-logs" onClick={() => props.onAsk("logs")}>
          {l10n.deploy.logs}
        </Button>
        <Button variant="quiet" disabled={props.busy || !d?.project} data-action="deploy-secret" onClick={() => props.onAsk("secret")}>
          {l10n.deploy.secret}
        </Button>
      </div>
    </div>
  );
}

/** One deploy plugin: its switch, its CLI's sign-in, the repos it deploys, and what has shipped. */
function TargetCard(props: { target: DeployTarget; workspaceDir: string; npm: boolean; dirs: string[]; onChanged: () => Promise<void> }) {
  const { target, workspaceDir } = props;
  const settings = useStore((s) => s.settings);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);

  const act = async (work: () => Promise<Deployed>) => {
    setBusy(true);
    setSaid(null);
    try {
      const done = await work();
      setSaid(done);
      if (!done.ok) throw new Error(done.message);
    } catch (e) {
      setSaid((s) => s ?? { ok: false, message: (e as Error).message });
      throw e;
    } finally {
      setBusy(false);
      await props.onChanged();
    }
  };
  // A refusal shows in the card; the dialogs that call act keep it too.
  const quietly = (work: () => Promise<Deployed>) => act(work).catch(() => {});

  const toggle = (on: boolean) => {
    setSaid(null);
    setDeployPlugin(settings, target.id, on).then(props.onChanged, (e: Error) => setSaid({ ok: false, message: e.message }));
  };

  const name = l10n.plugins.labelVersion(target.label, target.version);
  const dir = target.repos[0]?.dir ?? target.unclaimed[0]?.dir ?? props.dirs[0];
  return (
    <div className={styles.target} data-deploy-target={target.id} data-enabled={target.enabled}>
      <div className={styles.targetHead}>
        <span className={styles.targetName}>{name}</span>
        <Switch on={target.enabled} label={l10n.deploy.onOff(target.label)} data-setting={`plugin.${target.id}`} onChange={toggle} />
      </div>
      {!target.enabled ? (
        <Note>{l10n.deploy.off}</Note>
      ) : (
        <>
          <Account target={target} dir={dir} npm={props.npm} busy={busy} onAct={quietly} />
          {target.repos.length === 0 && target.unclaimed.length === 0 && <Note>{l10n.deploy.noRepos}</Note>}
          {target.repos.map((repo) => (
            <RepoRow
              key={repo.dir}
              target={target}
              repo={repo}
              busy={busy}
              onPreview={() => void quietly(() => deployPreview(workspaceDir, target.id, repo.dir))}
              onAsk={(kind) => setAsking({ kind, repo })}
            />
          ))}
          {target.unclaimed.map((repo) => (
            <div key={repo.dir} className={styles.unclaimed} data-deploy-unclaimed={repo.repo}>
              <span className={styles.quiet}>{repo.repo}</span>
              <Button variant="quiet" disabled={busy} title={target.setUpExplanation} data-action="deploy-set-up" onClick={() => void quietly(() => deploySetUp(target.id, repo.dir))}>
                {target.setUpLabel}
              </Button>
            </div>
          ))}
          {said && (
            <div className={styles.said} data-deploy-said={said.ok ? "ok" : "refused"}>
              {said.ok ? <Note>{said.message}</Note> : <Refusal>{said.message}</Refusal>}
              {said.url && (
                <button className={styles.link} data-action="open-deployed" onClick={() => openPage(said.url)}>
                  {said.url}
                </button>
              )}
              {!said.ok && said.log && <pre className={styles.logs}>{said.log}</pre>}
            </div>
          )}
          {target.production.length > 0 && (
            <div className={styles.records}>
              <span className={styles.recordsHead}>{l10n.deploy.productionList}</span>
              {target.production.slice(0, SHOWN).map((record) => (
                <RecordRow key={`${record.project}:${record.at}`} record={record} />
              ))}
            </div>
          )}
          {target.repos.length > 0 && (
            <div className={styles.records}>
              <span className={styles.recordsHead}>{l10n.deploy.previews}</span>
              {target.previews.length === 0 && <span className={styles.quiet}>{l10n.deploy.noPreviews}</span>}
              {target.previews.slice(0, SHOWN).map((record) => (
                <RecordRow key={`${record.project}:${record.branch}:${record.at}`} record={record} />
              ))}
            </div>
          )}
        </>
      )}
      {asking?.kind === "production" && (
        <ProductionDialog
          target={target}
          repo={asking.repo}
          onDeploy={(branch, commit) => act(() => deployProduction(workspaceDir, target.id, asking.repo.dir, branch, commit))}
          onClose={() => setAsking(null)}
        />
      )}
      {asking?.kind === "logs" && <LogsDialog workspaceDir={workspaceDir} target={target} repo={asking.repo} onClose={() => setAsking(null)} />}
      {asking?.kind === "secret" && (
        <SecretDialog
          target={target}
          repo={asking.repo}
          onSet={(name, value, scope) => act(() => setDeploySecret(target.id, asking.repo.dir, name, value, scope))}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/**
 * Deploy, in Source Control: Cloudflare Workers and Vercel, each switched on
 * or off as in Settings > Plugins; the section shows only while one is on. A
 * switched-on one shows its CLI's sign-in,
 * the checkouts it deploys with Preview (the checkout's branch), Production
 * (the merged main checkout, after a confirm that names the commit), Logs
 * and a secret, a set up for the ones it does not, and what has shipped.
 */
export function Deploy(props: { dirs: string[] }) {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const [status, setStatus] = useState<DeployStatus | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const key = props.dirs.join("\n");

  const reread = useCallback(async () => {
    if (!workspaceDir) return;
    setReading(true);
    try {
      setStatus(await readDeployStatus(workspaceDir, key ? key.split("\n") : []));
      setRefused(null);
    } catch (e) {
      setRefused((e as Error).message);
    } finally {
      setReading(false);
    }
  }, [workspaceDir, key]);

  useEffect(() => {
    void reread();
  }, [reread]);

  if (!workspaceDir || (!status && !refused)) return null;
  const on = status?.targets.filter((t) => t.enabled).length ?? 0;
  return (
    <Section
      label={l10n.deploy.label}
      count={on}
      actions={
        <IconButton title={l10n.deploy.refresh} disabled={reading} data-action="deploy-refresh" onClick={() => void reread()}>
          <RefreshCw size={13} />
        </IconButton>
      }
    >
      <div className={styles.body} data-deploy>
        {refused && <Refusal>{refused}</Refusal>}
        {status && !status.nodeFound && <Note>{l10n.deploy.noNode}</Note>}
        {status?.targets.map((target) => (
          <TargetCard key={target.id} target={target} workspaceDir={workspaceDir} npm={status.npmFound} dirs={props.dirs} onChanged={reread} />
        ))}
      </div>
    </Section>
  );
}
