import { Check, Laptop, RefreshCw, Smartphone, Trash2, Wifi } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { canServePhones, type PhoneAction, type PhonePairingView, type PhoneState, type PhoneStatus } from "../../../shared/phone.ts";
import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import { qrModules } from "../../lib/qr.ts";
import { useNow } from "../../lib/time.ts";
import { CAPABILITIES, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { Digits } from "./Digits.tsx";
import shared from "./EnvironmentsSection.module.scss";
import styles from "./PhoneGroup.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.environments.phone;

type Trouble = Exclude<PhoneState, "off" | "starting" | "ready">;

/** Where the operator puts [state] right when Tailscale itself gave no page for it. */
const PAGES: Partial<Record<Trouble, string>> = {
  missing: "https://tailscale.com/download",
  needsApproval: "https://login.tailscale.com/admin/machines",
  noHttps: "https://login.tailscale.com/admin/dns",
};

/** The command that puts [state] right, where one does. The operator runs it: signing in and permissions are theirs. */
function commandFor(state: Trouble, platform: string | undefined): string | undefined {
  // Elsewhere Tailscale is an app with its own window.
  if (platform !== "linux") return undefined;
  if (state === "signedOut" || state === "stopped") return "sudo tailscale up";
  if (state === "notRunning") return "sudo systemctl enable --now tailscaled";
  return state === "denied" ? "sudo tailscale set --operator=$USER" : undefined;
}

/** What stands in the way of phone access, and the next step. */
function TroubleCard(props: { status: PhoneStatus; state: Trouble; busy: boolean; onCheck: () => void }) {
  const platform = useStore((s) => s.machine?.platform);
  const words = t.trouble[props.state];
  const page = props.status.fixUrl ?? PAGES[props.state];
  const command = commandFor(props.state, platform);
  // Only a failure nobody foresaw needs Tailscale's own words: the others are said better here.
  const why = props.state === "failed" ? props.status.detail : undefined;
  return (
    <SettingBlock words="tailscale install sign in https certificate serve">
      <div className={shared.ceremony} role="status" data-phone-trouble={props.state}>
        <div className={shared.ceremonyTitle}>{words.title}</div>
        <div className={shared.hint}>{words.next}</div>
        {why && <div className={shared.hint}>{t.said(why)}</div>}
        {command && (
          <div className={styles.command}>
            <span className={shared.hint}>{t.runThis}</span>
            <div className={shared.codeBox}>
              <code>{command}</code>
              <CopyButton text={command} />
            </div>
          </div>
        )}
        <div className={shared.row}>
          <Button variant="primary" disabled={props.busy} data-action="phone-check" onClick={props.onCheck}>
            <RefreshCw size={13} className={props.busy ? shared.spin : undefined} />
            {t.checkAgain}
          </Button>
          {page && (
            <a className={styles.page} href={page} target="_blank" rel="noreferrer">
              {t.openPage}
            </a>
          )}
        </div>
      </div>
    </SettingBlock>
  );
}

/** [text] as a QR code: dark on white in every theme, as a camera reads it best. */
export function QrCode(props: { text: string; label: string }) {
  const drawn = useMemo(() => {
    const rows = qrModules(props.text);
    if (!rows) return null;
    let path = "";
    rows.forEach((row, y) => row.forEach((on, x) => on && (path += `M${x + 4} ${y + 4}h1v1h-1z`)));
    return { path, size: rows.length + 8 };
  }, [props.text]);
  if (!drawn) return null;
  return (
    <svg className={styles.qr} viewBox={`0 0 ${drawn.size} ${drawn.size}`} role="img" aria-label={props.label} shapeRendering="crispEdges">
      <path d={drawn.path} />
    </svg>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** The code to scan, then the phone that used it, to compare digits with and answer. */
function Pairing(props: { pairing: PhonePairingView; busy: boolean; act: (action: PhoneAction) => void }) {
  const { request, expiresAt } = props.pairing;
  // The one code, by either way in: the operator picks when both are on.
  const [byLan, setByLan] = useState(false);
  const lan = props.pairing.lanLink !== undefined && (byLan || props.pairing.link === undefined);
  const link = lan ? props.pairing.lanLink : props.pairing.link;
  const left = Math.max(0, Math.ceil((expiresAt - useNow(true)) / 1000));
  if (request) {
    const device = request.device || t.unnamed;
    return (
      <div className={shared.ceremony} data-attention data-phone-request={request.id}>
        <div className={shared.ceremonyTitle}>{t.requestTitle}</div>
        <Digits value={request.digits} />
        <div className={shared.hint}>{request.user ? t.requestFromUser(device, request.user) : t.requestFrom(device)}</div>
        <div className={shared.row}>
          <Button variant="primary" disabled={props.busy} data-action="phone-approve" onClick={() => props.act({ do: "answerPairing", id: request.id, approve: true })}>
            <Check size={13} />
            {t.approve}
          </Button>
          <Button disabled={props.busy} data-action="phone-refuse" onClick={() => props.act({ do: "answerPairing", id: request.id, approve: false })}>
            {t.refuse}
          </Button>
        </div>
      </div>
    );
  }
  if (!link || left === 0) return null;
  return (
    <div className={shared.window} data-phone-pairing>
      <div className={styles.scan}>
        <QrCode text={link} label={lan ? t.lanQrLabel : t.qrLabel} />
        <div className={styles.scanWords}>
          <div className={shared.ceremonyTitle} data-phone-way={lan ? "lan" : "tailscale"}>
            {lan ? t.lanScan : t.scan}
          </div>
          <div className={shared.countdown}>{t.expiresIn(clock(left))}</div>
          {props.pairing.link !== undefined && props.pairing.lanLink !== undefined && (
            <div className={shared.row} role="group">
              <Button variant={lan ? "quiet" : undefined} aria-pressed={!lan} data-action="pair-via-tailscale" onClick={() => setByLan(false)}>
                {t.viaTailscale}
              </Button>
              <Button variant={lan ? undefined : "quiet"} aria-pressed={lan} data-action="pair-via-lan" onClick={() => setByLan(true)}>
                {t.viaLan}
              </Button>
            </div>
          )}
          <div className={shared.row}>
            <CopyButton text={link} label={t.copyLink} />
            <Button variant="quiet" onClick={() => props.act({ do: "closePairing" })}>
              {t.cancelPairing}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The operator's own phone: turning its access on over Tailscale, pairing
 * one by QR code and digits, and the phones paired, each removable. Only an
 * app window has it, on an engine that can serve one.
 */
/** Settings > Phone: the group, or why this window has none. */
/** Where the phone app lives until a store has it. */
const PHONE_APP_PAGE = "https://github.com/commandslate/CommandSlateMobile";

/** Tailscale's mark: nine dots, the middle row and the one under it lit. */
function TailscaleMark() {
  const lit = new Set([3, 4, 5, 7]);
  return (
    <svg width={17} height={17} viewBox="0 0 13 13" aria-hidden>
      {Array.from({ length: 9 }, (_unused, at) => (
        <circle key={at} cx={2 + (at % 3) * 4.5} cy={2 + Math.floor(at / 3) * 4.5} r={1.6} fill="currentColor" opacity={lit.has(at) ? 1 : 0.3} />
      ))}
    </svg>
  );
}

export function PhoneSection() {
  const able = useStore((s) => canServePhones(s.status?.capabilities));
  if (CAPABILITIES.phones && able) return <PhoneGroup />;
  return <SettingGroup title={l10n.environments.phone.heading} note={l10n.environments.phone.notHere} children={null} />;
}

export function PhoneGroup() {
  const able = useStore((s) => canServePhones(s.status?.capabilities));
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [askingLan, setAskingLan] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const offered = CAPABILITIES.phones && able;
  const now = useNow((status?.phones.length ?? 0) > 0);

  useEffect(() => {
    if (!offered) return;
    const off = window.commandslate.onEvent((event) => {
      if (event.type === "phone") setStatus(event.status);
    });
    void window.commandslate.phone({ do: "status" }).then(setStatus, () => undefined);
    return off;
  }, [offered]);

  const act = useCallback(async (action: PhoneAction): Promise<PhoneStatus | null> => {
    setBusy(true);
    setRefused(null);
    try {
      const after = await window.commandslate.phone(action);
      setStatus(after);
      return after;
    } catch (e) {
      setRefused((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  if (!offered || !status) return null;

  /** Finds this computer's public name first, to name it in the question; what stands in the way shows instead. */
  const begin = async () => {
    const seen = await act({ do: "look" });
    if (seen?.state === "off" && seen.machine) setAsking(seen.machine);
  };
  const { state, on, lan } = status;
  const ready = state === "ready" || lan.state === "ready";
  const trouble = state === "off" || state === "starting" || state === "ready" ? null : state;

  return (
    <SettingGroup title={t.heading}>
      <SettingBlock>
        <div className={styles.ways}>
          <div className={styles.wayCard}>
            <div className={styles.wayPicture} aria-hidden>
              <Laptop size={22} />
              <span className={styles.wayLink}>
                <TailscaleMark />
              </span>
              <Smartphone size={22} />
            </div>
            <div className={styles.wayName}>{t.ways.anywhere}</div>
            <div className={styles.wayAbout}>{t.ways.anywhereNeeds}</div>
          </div>
          <div className={styles.wayCard}>
            <div className={styles.wayPicture} aria-hidden>
              <Laptop size={22} />
              <span className={styles.wayLink}>
                <Wifi size={17} />
              </span>
              <Smartphone size={22} />
            </div>
            <div className={styles.wayName}>{t.ways.home}</div>
            <div className={styles.wayAbout}>{t.ways.homeNeeds}</div>
          </div>
        </div>
      </SettingBlock>
      <SettingRow name={t.app.name} about={t.app.about} words="app install download github android iphone apk store">
        <a className={styles.page} href={PHONE_APP_PAGE} target="_blank" rel="noreferrer">
          {t.app.open}
        </a>
        <CopyButton text={t.app.ask(PHONE_APP_PAGE)} label={t.app.copyAsk} />
      </SettingRow>
      <SettingRow name={t.toggle} about={t.about} words="phone mobile iphone android tailscale remote away browser">
        <Switch on={on} label={t.toggle} disabled={busy} data-setting="phone-access" onChange={(next) => void (next ? begin() : act({ do: "turnOff" }))} />
      </SettingRow>

      {trouble && <TroubleCard status={status} state={trouble} busy={busy} onCheck={() => void (on ? act({ do: "look" }) : begin())} />}
      {!trouble && (busy || state === "starting") && state !== "ready" && (
        <SettingBlock>
          <div className={shared.waiting}>
            <RefreshCw size={13} className={shared.spin} aria-hidden />
            {on ? t.starting : t.looking}
          </div>
        </SettingBlock>
      )}
      {state === "off" && status.detail && <Refusal>{t.leftOver(status.detail)}</Refusal>}

      <SettingRow name={t.lanToggle} about={t.lanAbout} words="local network lan wifi wi-fi home same network no tailscale app">
        <Switch on={lan.on} label={t.lanToggle} disabled={busy} data-setting="phone-lan" onChange={(next) => (next ? setAskingLan(true) : void act({ do: "lanOff" }))} />
      </SettingRow>
      {lan.state === "starting" && (
        <SettingBlock>
          <div className={shared.waiting}>
            <RefreshCw size={13} className={shared.spin} aria-hidden />
            {t.lanStarting}
          </div>
        </SettingBlock>
      )}
      {lan.state === "noNetwork" && <Refusal>{t.lanNoNetwork}</Refusal>}
      {lan.state === "failed" && <Refusal>{t.lanFailed(lan.detail ?? "")}</Refusal>}

      {ready && (
        <SettingBlock name={t.pairTitle} about={state === "ready" ? t.pairAbout : t.lanPairAbout} words="qr code scan digits">
          <div className={shared.status}>
            <Dot state="done" />
            <span className={shared.statusWords}>
              {state === "ready" && <span className={styles.way}>{t.readyAt(status.address ?? "")}</span>}
              {lan.state === "ready" && <span className={styles.way} data-phone-lan-address>{t.lanReadyAt(lan.address ?? "")}</span>}
            </span>
            {!status.pairing && (
              <Button variant="primary" disabled={busy} data-action="pair-phone" onClick={() => void act({ do: "openPairing" })}>
                <Smartphone size={13} />
                {t.pair}
              </Button>
            )}
          </div>
          {status.pairing && <Pairing pairing={status.pairing} busy={busy} act={(action) => void act(action)} />}
        </SettingBlock>
      )}

      {status.phones.length > 0 && (
        <SettingBlock name={t.phones} words="revoke remove disconnect">
          <div className={shared.list}>
            {status.phones.map((phone) => {
              const used = new Date(phone.lastUsedAt).toISOString();
              return (
                <div key={phone.id} className={shared.card} data-phone={phone.id}>
                  <span className={shared.tile} aria-hidden>
                    <Smartphone size={16} />
                  </span>
                  <div className={shared.cardMeta}>
                    <div className={shared.cardTitle}>
                      <span className={shared.name}>{phone.name || t.unnamed}</span>
                      {phone.connected && (
                        <span className={shared.badge} data-state="ready">
                          <Dot state="done" />
                          {t.connected}
                        </span>
                      )}
                    </div>
                    <div className={shared.cardSub}>{now - phone.lastUsedAt < 60_000 ? t.lastUsedNow : t.lastUsed(ago(used, now))}</div>
                  </div>
                  <div className={shared.actions}>
                    <Button variant="quiet" title={t.removeHint} disabled={busy} data-action="remove-phone" onClick={() => void act({ do: "revoke", id: phone.id })}>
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
      {refused && <Refusal>{refused}</Refusal>}

      {askingLan && <Confirm title={t.lanConfirmTitle} body={t.lanConfirmBody} action={t.lanConfirmAction} onConfirm={() => window.commandslate.phone({ do: "lanOn" }).then(setStatus)} onClose={() => setAskingLan(false)} />}
      {asking && (
        <Confirm title={t.confirmTitle} body={t.confirmBody(asking)} action={t.confirmAction} onConfirm={() => window.commandslate.phone({ do: "turnOn" }).then(setStatus)} onClose={() => setAsking(null)} />
      )}
    </SettingGroup>
  );
}
