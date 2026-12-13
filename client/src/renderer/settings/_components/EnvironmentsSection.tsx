import { Check, Copy, KeyRound, Laptop, Link, LoaderCircle, RefreshCw, Settings as SettingsIcon, ShieldAlert, Terminal, Trash2, Wifi } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { LanPairingCodeReply, LanStatusReply } from "../../../engine/wire.ts";
import type { LocalNetworkAccess, NearbyEnvironment, SshTargetStep } from "../../../shared/bridge.ts";
import { pairingLinkOf, pairingPreviewOf } from "../../../shared/pairingLink.ts";
import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import { riskyFolderWarning } from "../../lib/riskyFolder.ts";
import { environmentAddress, environmentStateDot, environmentStateLabel } from "../../lib/environmentState.ts";
import { addSshTarget, ask, askPermission, loadSpaceSharing, openPermissionSettings, setSpaceSharing, takePairLinkCode, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { Field } from "../../ui/Field.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import styles from "./EnvironmentsSection.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.environments;

/** Six digits as two groups of three, the way they are read aloud. */
const spaced = (digits: string) => `${digits.slice(0, 3)} ${digits.slice(3)}`;

/** The number two computers compare, one tile per digit, big enough to read across a desk. */
function Digits(props: { value: string }) {
  return (
    <span className={styles.digits} role="img" aria-label={spaced(props.value)} data-digits={props.value}>
      {[...props.value].map((digit, at) => (
        <span key={at} className={styles.digit} aria-hidden>
          {digit}
        </span>
      ))}
    </span>
  );
}


/**
 * macOS keeps an app off the local network until the operator allows it.
 * The first press makes macOS ask; once it has asked (or was answered no),
 * only System Settings can change it, so the banner sends them there.
 */
function LanAccessBanner(props: { asked: boolean; checking: boolean; onAllow: () => void; onOpenSettings: () => void; onCheck: () => void }) {
  return (
    <div className={styles.banner} role="alert" data-lan-access="blocked">
      <ShieldAlert size={18} className={styles.bannerIcon} aria-hidden />
      <div className={styles.bannerWords}>
        <div className={styles.bannerTitle}>{t.lanAccessTitle}</div>
        <div className={styles.bannerBody}>{props.asked ? t.lanAccessDeniedBody : t.lanAccessBody}</div>
        <div className={styles.row}>
          {props.asked ? (
            <>
              <Button variant="primary" onClick={props.onOpenSettings} data-action="lan-open-settings">
                <SettingsIcon size={13} />
                {t.lanAccessOpenSettings}
              </Button>
              <Button disabled={props.checking} onClick={props.onCheck} data-action="lan-check">
                <RefreshCw size={13} />
                {props.checking ? t.lanAccessChecking : t.lanAccessCheckAgain}
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={props.checking} onClick={props.onAllow} data-action="lan-allow">
              {props.checking ? t.lanAccessChecking : t.lanAccessAllow}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

const SSH_STEPS: readonly SshTargetStep[] = ["connecting", "starting", "sharing", "pairing"];

/** Each step of adding a target over SSH, as the list beside it reads. */
function sshStepWords(step: SshTargetStep, destination: string): string {
  switch (step) {
    case "connecting":
      return t.sshStepConnecting(destination);
    case "starting":
      return t.sshStepStarting;
    case "sharing":
      return t.sshStepSharing;
    case "pairing":
      return t.sshStepPairing;
  }
}

/**
 * Adding a target the operator can already `ssh` into: CommandSlate sets it
 * up and pairs through that SSH session, so nobody has to be at it and it
 * need not be on this network.
 */
function SshTarget() {
  const [hosts, setHosts] = useState<string[]>([]);
  const [destination, setDestination] = useState("");
  const [port, setPort] = useState("");
  const [name, setName] = useState("");
  const [keepRunning, setKeepRunning] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const step = useStore((s) => s.sshTargetStep);
  useEffect(() => {
    void window.commandslate.sshHosts().then(setHosts, () => setHosts([]));
  }, []);
  const add = async () => {
    const to = destination.trim();
    if (!to || busy) return;
    setBusy(to);
    setRefused(null);
    try {
      const res = await addSshTarget({ destination: to, sshPort: Number(port) || undefined, keepRunning }, name.trim() || undefined);
      if (!res.ok) setRefused(res.reason);
      else {
        setDestination("");
        setPort("");
        setName("");
      }
    } catch (e) {
      setRefused((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const at = step ? SSH_STEPS.indexOf(step) : -1;
  return (
    <SettingBlock name={t.sshHeading} about={t.sshAbout} words="ssh remote server target add delegate tailscale vpn key host config">
      {busy ? (
        <div className={styles.ceremony} data-ssh-progress>
          <ol className={styles.steps}>
            {SSH_STEPS.map((s, i) => (
              <li key={s} data-done={i < at || undefined} data-current={i === at || undefined}>
                {i === at && <LoaderCircle size={13} className={styles.spin} aria-hidden />} {sshStepWords(s, busy)}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className={styles.form}>
          <div className={styles.row}>
            <Field
              className={styles.grow}
              value={destination}
              list="cs-ssh-hosts"
              placeholder={t.sshDestinationPlaceholder}
              aria-label={t.sshDestinationPlaceholder}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => setDestination(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void add()}
              data-field="ssh-destination"
            />
            <Field
              className={styles.port}
              value={port}
              inputMode="numeric"
              placeholder={t.sshPortPlaceholder}
              aria-label={t.sshPortPlaceholder}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
            />
            <Button variant="primary" data-action="add-ssh-target" disabled={!destination.trim()} onClick={() => void add()}>
              <Terminal size={13} />
              {t.sshAdd}
            </Button>
          </div>
          <datalist id="cs-ssh-hosts">
            {hosts.map((h) => (
              <option key={h} value={h} />
            ))}
          </datalist>
          <Field value={name} placeholder={t.namePlaceholder} aria-label={t.namePlaceholder} onChange={(e) => setName(e.target.value)} data-field="ssh-name" />
          <div>
            <Checkbox checked={keepRunning} onChange={setKeepRunning} data-action="ssh-keep-running">
              {t.sshKeepRunning}
            </Checkbox>
            <div className={styles.hint}>{t.sshKeepRunningHint}</div>
          </div>
        </div>
      )}
      {refused && <Refusal>{refused}</Refusal>}
    </SettingBlock>
  );
}

/**
 * Whether the open space shows in its paired computers' own space lists.
 * Not offered with no computer paired, nor in a space mirrored here from
 * another computer: that one is shown or hidden from its source.
 */
function SpaceOnPairedComputers() {
  const workspace = useWorkspaceSettings();
  const paired = useStore((s) => s.environments.length > 0);
  const mirrored = useStore((s) => !!s.workspaces.find((w) => w.workspaceDir === s.workspaceDir)?.mirroredFrom);
  const picked = useStore((s) => (s.workspaceDir ? s.spaceEnvironmentDefaults[s.workspaceDir] : undefined));
  // The store's copy, which the sidebar's Sharing menu writes too, so both show the same value.
  const dir = workspace.dir;
  const shared = useStore((s) => (dir ? s.spaceSharing[dir] : undefined));
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (dir) void loadSpaceSharing(dir);
  }, [dir]);
  if (!workspace.open || !paired || mirrored) return null;
  const value = shared === undefined ? workspace.values.show_on_paired_computers : shared;
  const change = async (next: boolean | null) => {
    if (!dir) return;
    setRefused(null);
    await setSpaceSharing(dir, next).catch((e: Error) => setRefused(e.message));
  };
  return (
    <SettingGroup title={t.spaceHeading} workspace>
      <SettingRow
        name={t.showSpaceToggle}
        about={t.showSpaceDesc}
        disabled={!workspace.ready}
        words="show hide space mirror paired computers remote devices sharing"
        changed={typeof value === "boolean"}
        onReset={() => void change(null)}
      >
        <Switch
          on={typeof value === "boolean" ? value : !!picked}
          label={t.showSpaceToggle}
          disabled={!workspace.ready}
          data-setting="show_on_paired_computers"
          onChange={(on) => void change(on)}
        />
      </SettingRow>
      {(refused ?? workspace.refused) && <Refusal>{refused ?? workspace.refused}</Refusal>}
    </SettingGroup>
  );
}

/**
 * Settings > Environments: the computers this one runs threads on (found
 * nearby or added by code), and this computer shared with others (TLS
 * listener, single-use pairing window, repos root, paired devices).
 */
export function EnvironmentsSection() {
  const environments = useStore((s) => s.environments);
  const [hostStatus, setHostStatus] = useState<LanStatusReply | null>(null);
  const [reposRoot, setReposRoot] = useState("");
  const machine = useStore((s) => s.machine);
  const platform = machine?.platform;
  const reposRisky = riskyFolderWarning(hostStatus?.reposRoot ?? "", platform, machine?.home);
  const [pairing, setPairing] = useState<LanPairingCodeReply | null>(null);
  const [pairingSpan, setPairingSpan] = useState(300);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Client-side add environment form.
  const [codeInput, setCodeInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  // Pairing with a computer found on the network: no code, two matching numbers.
  const [nearby, setNearby] = useState<NearbyEnvironment[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [offer, setOffer] = useState<{ pairingId: string; digits: string; hostName: string; confirmed: boolean } | null>(null);
  const scanNearby = useCallback(async () => {
    setScanning(true);
    try {
      setNearby(await window.commandslate.nearbyEnvironments());
    } catch (e) {
      setPairError((e as Error).message);
    } finally {
      setScanning(false);
    }
  }, []);
  useEffect(() => {
    void scanNearby();
  }, [scanNearby]);

  // Whether macOS lets the app on the network at all: without it every scan finds nobody.
  const [lanAccess, setLanAccess] = useState<LocalNetworkAccess | null>(null);
  const [lanAsked, setLanAsked] = useState(false);
  const [lanChecking, setLanChecking] = useState(false);
  const checkLan = useCallback(async (): Promise<LocalNetworkAccess> => {
    setLanChecking(true);
    try {
      const access = await window.commandslate.localNetworkAccess();
      setLanAccess((was) => {
        if (was === "blocked" && access === "allowed") void scanNearby();
        return access;
      });
      return access;
    } catch {
      setLanAccess("unknown");
      return "unknown";
    } finally {
      setLanChecking(false);
    }
  }, [scanNearby]);
  useEffect(() => {
    void checkLan();
  }, [checkLan]);
  // Coming back from System Settings, or from macOS's own prompt, is when the answer changes.
  useEffect(() => {
    if (lanAccess !== "blocked") return;
    const recheck = () => void checkLan();
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [lanAccess, checkLan]);
  const allowLan = async () => {
    setLanChecking(true);
    try {
      await askPermission("localNetwork");
    } catch {
      // The check below says how it went.
    }
    if ((await checkLan()) !== "allowed") setLanAsked(true);
  };
  const lanBlocked = lanAccess === "blocked";
  // Even with this Mac allowed, the other computer may be the one macOS is keeping off,
  // and it says so only as "no route": the switch is offered wherever that may be why.
  const mac = useStore((s) => s.machine?.platform === "darwin");
  const localNetworkButton = (
    <Button variant="quiet" data-action="open-local-network-settings" onClick={() => void openPermissionSettings("localNetwork")}>
      <SettingsIcon size={13} />
      {t.openLocalNetwork}
    </Button>
  );

  const startNearby = async (found: NearbyEnvironment) => {
    setPairBusy(true);
    setPairError(null);
    try {
      const res = await window.commandslate.beginNearbyPairing(found.host, found.port);
      if (res.ok) setOffer({ pairingId: res.pairingId, digits: res.digits, hostName: res.hostName, confirmed: false });
      else setPairError(res.reason);
    } catch (e) {
      setPairError((e as Error).message);
    } finally {
      setPairBusy(false);
    }
  };
  const confirmNearby = async () => {
    if (!offer) return;
    setOffer({ ...offer, confirmed: true });
    try {
      const res = await window.commandslate.confirmNearbyPairing(offer.pairingId, nameInput.trim() || undefined);
      if (!res.ok) setPairError(res.reason);
      else setNameInput("");
    } catch (e) {
      setPairError((e as Error).message);
    }
    // Only if it is still this pairing: a cancel may have started another.
    setOffer((now) => (now?.pairingId === offer.pairingId ? null : now));
    void scanNearby();
  };
  const cancelNearby = () => {
    if (!offer) return;
    void window.commandslate.cancelNearbyPairing(offer.pairingId);
    setOffer(null);
  };

  // A pairing link the OS opened fills the field; pairing stays the operator's press.
  const linked = useStore((s) => s.pairLinkCode);
  useEffect(() => {
    const code = takePairLinkCode();
    if (code === null) return;
    setCodeInput(code);
    setCodeOpen(true);
    setPairError(null);
  }, [linked]);
  const preview = codeInput.trim() ? pairingPreviewOf(codeInput) : null;

  // Opening at sign-in is the OS's to keep, so it is read from the app, not the engine.
  const [atLogin, setAtLogin] = useState<{ supported: boolean; on: boolean } | null>(null);
  useEffect(() => {
    void window.commandslate.loginItem().then(setAtLogin, () => setAtLogin(null));
  }, []);
  const toggleAtLogin = async (on: boolean) => {
    try {
      setAtLogin(await window.commandslate.setLoginItem(on));
    } catch (e) {
      setHostError((e as Error).message);
    }
  };

  const loadHostStatus = useCallback(async () => {
    try {
      const res = await ask({ type: "lanStatus" }, "lanStatus", "local");
      setHostStatus(res);
      setReposRoot(res.reposRoot);
      setHostError(null);
    } catch (e) {
      setHostError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadHostStatus();
  }, [loadHostStatus]);

  // While pairing is open here, a nearby computer may ask: watch for it, and for the window closing.
  const openUntil = hostStatus?.pairingOpenUntil ?? 0;
  useEffect(() => {
    if (openUntil <= Date.now()) return;
    const id = setInterval(() => {
      void ask({ type: "lanStatus" }, "lanStatus", "local").then(
        (res) => {
          setHostStatus(res);
          if (!res.pairingOpenUntil) setPairing(null);
        },
        () => undefined,
      );
    }, 1500);
    return () => clearInterval(id);
  }, [openUntil]);

  const answerPairing = async (requestId: string, approve: boolean) => {
    setBusy(true);
    setHostError(null);
    try {
      const res = await ask({ type: "lanAnswerPairing", requestId, approve }, "lanStatus", "local");
      setHostStatus(res);
      if (!res.pairingOpenUntil) setPairing(null);
    } catch (e) {
      setHostError((e as Error).message);
      void loadHostStatus();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!pairing) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [pairing]);

  const toggleSharing = async (enabled: boolean) => {
    setBusy(true);
    setHostError(null);
    try {
      const res = await ask({ type: "lanConfigure", enabled }, "lanStatus", "local");
      setHostStatus(res);
      if (!enabled) setPairing(null);
    } catch (e) {
      setHostError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveReposRoot = async () => {
    if (!reposRoot.trim()) return;
    setBusy(true);
    setHostError(null);
    try {
      const res = await ask({ type: "lanConfigure", reposRoot: reposRoot.trim() }, "lanStatus", "local");
      setHostStatus(res);
      setReposRoot(res.reposRoot);
    } catch (e) {
      setHostError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const generateCode = async () => {
    setBusy(true);
    setHostError(null);
    try {
      const res = await ask({ type: "lanCreatePairingCode" }, "lanPairingCode", "local");
      setPairing(res);
      setPairingSpan(Math.max(1, Math.ceil((res.expiresAt - Date.now()) / 1000)));
      setCopied(null);
      // The status now says pairing is open, which starts the watch for a nearby computer asking.
      setHostStatus(await ask({ type: "lanStatus" }, "lanStatus", "local"));
    } catch (e) {
      setHostError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async (as: "code" | "link") => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(as === "link" ? pairingLinkOf(pairing.code) : pairing.code);
      setCopied(as);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // Clipboard may be unavailable in headless tests.
    }
  };

  const revokeDevice = async (deviceId: string) => {
    setBusy(true);
    setHostError(null);
    try {
      const res = await ask({ type: "lanRevokeDevice", deviceId }, "lanStatus", "local");
      setHostStatus(res);
    } catch (e) {
      setHostError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pairRemote = async () => {
    if (!codeInput.trim()) return;
    setPairBusy(true);
    setPairError(null);
    try {
      const res = await window.commandslate.pairEnvironment(codeInput.trim(), nameInput.trim() || undefined);
      if (!res.ok) {
        setPairError(res.reason);
      } else {
        setCodeInput("");
        setNameInput("");
        setCodeOpen(false);
      }
    } catch (e) {
      setPairError((e as Error).message);
    } finally {
      setPairBusy(false);
    }
  };

  const primaryAddr = hostStatus?.listening && hostStatus.port
    ? `${hostStatus.addresses[0] ?? hostStatus.host ?? "127.0.0.1"}:${hostStatus.port}`
    : null;

  const scanButton = !offer && (
    <Button variant="quiet" disabled={scanning || lanBlocked} onClick={() => void scanNearby()} data-action="scan">
      <RefreshCw size={13} className={scanning ? styles.spin : undefined} />
      {scanning ? t.nearbyScanning : t.nearbyScan}
    </Button>
  );

  return (
    <>
      <p className={styles.intro}>{t.intro}</p>

      {lanBlocked && (
        <LanAccessBanner
          asked={lanAsked}
          checking={lanChecking}
          onAllow={() => void allowLan()}
          onOpenSettings={() => void openPermissionSettings("localNetwork")}
          onCheck={() => void checkLan()}
        />
      )}

      <SettingGroup title={t.connectedHeading}>
        {environments.length > 0 && (
          <SettingBlock name={t.yourComputers} about={t.yourComputersAbout} words="remote environments list status offline reconnect remove">
            <div className={styles.list}>
              {environments.map((env) => {
                return (
                  <div key={env.id} className={styles.card} data-environment={env.id}>
                    <span className={styles.tile} aria-hidden>
                      <Laptop size={16} />
                    </span>
                    <div className={styles.cardMeta}>
                      <div className={styles.cardTitle}>
                        <span className={styles.name}>{env.name}</span>
                        <span className={styles.badge} data-state={env.state}>
                          <Dot state={environmentStateDot(env.state)} />
                          {environmentStateLabel(env.state)}
                        </span>
                      </div>
                      <div className={styles.cardSub}>
                        {environmentAddress(env)}
                        {env.engineVersion ? ` · v${env.engineVersion}` : ""}
                      </div>
                      {env.why && env.state !== "ready" && <div className={styles.why}>{env.why}</div>}
                      {env.tokenKeeping === "file" && <div className={styles.hint} data-token-keeping="file">{t.tokenInFile[platform ?? ""] ?? t.tokenInFileOther}</div>}
                      {env.tokenKeeping === "unreadable" && <div className={styles.why} data-token-keeping="unreadable">{t.tokenUnreadable}</div>}
                    </div>
                    <div className={styles.actions}>
                      {env.state !== "ready" && (
                        <Button onClick={() => void window.commandslate.reconnectEnvironment(env.id)}>
                          <RefreshCw size={13} />
                          {t.reconnect}
                        </Button>
                      )}
                      <Button variant="quiet" title={t.remove} data-action="remove-environment" onClick={() => void window.commandslate.removeEnvironment(env.id)}>
                        <Trash2 size={13} />
                        {t.remove}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </SettingBlock>
        )}

        <SettingBlock name={t.addComputer} about={offer ? undefined : t.addComputerAbout} words="nearby discover find network pair computer laptop digits number add environment code link">
          {offer ? (
            <div className={styles.ceremony} data-nearby-offer>
              <div className={styles.ceremonyTitle}>{t.compareHeading(offer.hostName)}</div>
              <Digits value={offer.digits} />
              <ol className={styles.steps}>
                <li data-done={offer.confirmed || undefined}>{t.stepCompare(offer.hostName)}</li>
                <li data-done={offer.confirmed || undefined}>{t.stepMatch}</li>
                <li data-current={offer.confirmed || undefined}>{t.stepApprove(offer.hostName)}</li>
              </ol>
              <div className={styles.row}>
                {offer.confirmed ? (
                  <span className={styles.waiting}>
                    <LoaderCircle size={13} className={styles.spin} />
                    {t.nearbyWaiting(offer.hostName)}
                  </span>
                ) : (
                  <Button variant="primary" onClick={() => void confirmNearby()}>
                    <Check size={13} />
                    {t.nearbyMatch}
                  </Button>
                )}
                <Button variant="quiet" onClick={cancelNearby}>
                  {t.nearbyCancel}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {nearby && nearby.length > 0 && (
                <div className={styles.list}>
                  {nearby.map((found) => (
                    <div key={found.fingerprint} className={styles.card} data-nearby={found.host}>
                      <span className={styles.tile} aria-hidden>
                        <Laptop size={16} />
                      </span>
                      <div className={styles.cardMeta}>
                        <div className={styles.cardTitle}>
                          <span className={styles.name}>{found.hostName}</span>
                        </div>
                        <div className={styles.cardSub}>
                          {found.host}:{found.port} · {found.alreadyPaired ? t.nearbyPaired : found.pairing ? t.nearbyReady : t.nearbyClosed}
                        </div>
                      </div>
                      {!found.alreadyPaired && (
                        <div className={styles.actions}>
                          <Button variant="primary" disabled={pairBusy || !found.pairing} onClick={() => void startNearby(found)}>
                            {t.pairAction}
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {(!nearby || nearby.length === 0) && (
                <div className={styles.empty} data-scanning={scanning || undefined}>
                  <Wifi size={20} className={styles.emptyIcon} aria-hidden />
                  <span>{lanBlocked ? t.nearbyBlocked : scanning || !nearby ? t.nearbyScanning : mac ? t.nearbyNoneMac : t.nearbyNone}</span>
                </div>
              )}
              <div className={styles.row}>
                {scanButton}
                {mac && !lanBlocked && !scanning && nearby?.length === 0 && localNetworkButton}
              </div>

              <details className={styles.disclosure} open={codeOpen} onToggle={(e) => setCodeOpen(e.currentTarget.open)}>
                <summary data-action="use-code">{t.useCode}</summary>
                <div className={styles.form}>
                  <div className={styles.row}>
                    <Field
                      className={styles.grow}
                      value={codeInput}
                      placeholder={t.pairingCodePlaceholder}
                      onChange={(e) => setCodeInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void pairRemote()}
                      aria-label={t.pairingCodePlaceholder}
                    />
                    <Button variant="primary" data-action="pair-with-code" disabled={pairBusy || !codeInput.trim()} onClick={() => void pairRemote()}>
                      {pairBusy ? t.pairingBusy : t.pairAction}
                    </Button>
                  </div>
                  {preview && <div className={styles.hint}>{t.pairingPreview(preview.hostName, preview.address)}</div>}
                  <Field value={nameInput} placeholder={t.namePlaceholder} onChange={(e) => setNameInput(e.target.value)} aria-label={t.namePlaceholder} data-field="pair-name" />
                </div>
              </details>
            </>
          )}
          {pairError && <Refusal>{pairError}</Refusal>}
          {pairError?.includes("Local Network") && <div className={styles.row}>{localNetworkButton}</div>}
        </SettingBlock>

        <SshTarget />
      </SettingGroup>

      <SpaceOnPairedComputers />

      <SettingGroup title={t.shareHeading}>
        <SettingRow name={t.shareToggle} about={t.shareDesc} words="share computer lan listener tls">
          <Switch
            on={!!hostStatus?.enabled}
            label={t.shareToggle}
            disabled={busy || !hostStatus}
            onChange={(on) => void toggleSharing(on)}
          />
        </SettingRow>

        {hostStatus?.enabled && (
          <SettingBlock words="fingerprint tls address pair computer code link">
            <div className={styles.status}>
              <Dot state={primaryAddr ? "done" : "idle"} />
              <span className={styles.statusWords}>{primaryAddr ? t.sharingAt(primaryAddr) : t.notListening}</span>
              {hostStatus.listening && !pairing && (
                <Button variant="primary" disabled={busy} onClick={() => void generateCode()} data-action="pair-a-computer">
                  <KeyRound size={13} />
                  {t.generateCode}
                </Button>
              )}
            </div>

            {hostStatus.pairingRequest && (
              <div className={styles.ceremony} data-attention data-pairing-request>
                <div className={styles.ceremonyTitle}>{t.pairRequestHeading(hostStatus.pairingRequest.deviceName)}</div>
                <Digits value={hostStatus.pairingRequest.code} />
                <div className={styles.hint}>{t.pairRequestAbout(hostStatus.pairingRequest.deviceName)}</div>
                <div className={styles.row}>
                  <Button variant="primary" disabled={busy} onClick={() => void answerPairing(hostStatus.pairingRequest!.requestId, true)}>
                    <Check size={13} />
                    {t.pairApprove}
                  </Button>
                  <Button disabled={busy} onClick={() => void answerPairing(hostStatus.pairingRequest!.requestId, false)}>
                    {t.pairRefuse}
                  </Button>
                </div>
              </div>
            )}

            {pairing && !hostStatus.pairingRequest && (
              <div className={styles.window} data-pairing-window>
                <div className={styles.windowHead}>
                  <span className={styles.ceremonyTitle}>{secondsLeft > 0 ? t.pairingOpenHeading : t.pairingExpired}</span>
                  {secondsLeft > 0 && <span className={styles.countdown}>{t.pairingExpiresIn(secondsLeft)}</span>}
                </div>
                {secondsLeft > 0 && (
                  <>
                    <span className={styles.timer} aria-hidden>
                      <span style={{ transform: `scaleX(${secondsLeft / pairingSpan})` }} />
                    </span>
                    <div className={styles.hint}>{t.pairingOpenSteps}</div>
                    <div className={styles.codeBox}>
                      <code>{pairing.code}</code>
                      <Button onClick={() => void copyCode("link")}>
                        {copied === "link" ? <Check size={13} /> : <Link size={13} />}
                        {copied === "link" ? t.copied : t.copyLink}
                      </Button>
                      <Button onClick={() => void copyCode("code")}>
                        {copied === "code" ? <Check size={13} /> : <Copy size={13} />}
                        {copied === "code" ? t.copied : t.copyCode}
                      </Button>
                    </div>
                  </>
                )}
                {secondsLeft === 0 && (
                  <div className={styles.row}>
                    <Button variant="primary" disabled={busy} onClick={() => void generateCode()}>
                      <KeyRound size={13} />
                      {t.generateCode}
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className={styles.fingerprintLine}>
              {t.fingerprintLabel} <span className={styles.fingerprint}>{hostStatus.fingerprint}</span>
            </div>
          </SettingBlock>
        )}

        {atLogin?.supported && (
          <SettingRow name={t.atLoginToggle} about={t.atLoginDesc} words="login startup boot restart autostart open sign in">
            <Switch on={atLogin.on} label={t.atLoginToggle} onChange={(on) => void toggleAtLogin(on)} />
          </SettingRow>
        )}

        <SettingBlock name={t.reposRootLabel} about={t.reposRootHint} words="repos root folder clone">
          <div className={styles.row}>
            <Field className={styles.grow} value={reposRoot} onChange={(e) => setReposRoot(e.target.value)} aria-label={t.reposRootLabel} />
            <Button disabled={busy || !reposRoot.trim() || reposRoot.trim() === hostStatus?.reposRoot} onClick={() => void saveReposRoot()}>
              {t.saveReposRoot}
            </Button>
          </div>
          {reposRisky && <div className={styles.hint} data-risky-folder>{reposRisky}</div>}
        </SettingBlock>

        <SettingBlock name={t.pairedDevicesHeading} words="paired devices revoke access">
          {!hostStatus || hostStatus.devices.length === 0 ? (
            <div className={styles.hint}>{t.noPairedDevices}</div>
          ) : (
            <div className={styles.list}>
              {hostStatus.devices.map((dev) => (
                <div key={dev.id} className={styles.card}>
                  <span className={styles.tile} aria-hidden>
                    <Laptop size={16} />
                  </span>
                  <div className={styles.cardMeta}>
                    <div className={styles.cardTitle}>
                      <span className={styles.name}>{dev.name}</span>
                    </div>
                    <div className={styles.cardSub}>
                      {t.pairedAt(dev.pairedAt)}
                      {dev.lastSeenAt ? ` · ${t.lastSeen(ago(dev.lastSeenAt, Date.now()))}` : ""}
                    </div>
                  </div>
                  <div className={styles.actions}>
                    <Button variant="quiet" disabled={busy} onClick={() => void revokeDevice(dev.id)}>
                      {t.revokeDevice}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SettingBlock>

        {hostError && <Refusal>{hostError}</Refusal>}
      </SettingGroup>
    </>
  );
}
