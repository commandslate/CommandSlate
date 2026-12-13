import { BadgeCheck, Star } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { starPromptOf } from "../../starPrompt.ts";
import { useSetting } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { starNow, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { KOKORO_VOICES, KOKORO_MODEL_LICENCE, voiceDisplayName, voiceLicence } from "../../../shared/kokoroVoices.ts";
import { PIPER_VOICES } from "../../../shared/piperVoices.ts";
import { activeNeuralVoice, upgradeBackend, useVoice } from "../../voice/tts.ts";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { COMPONENTS, THIRD_PARTY_LICENCES_FILE } from "../_lib/thirdParty.ts";
import styles from "./AboutSection.module.scss";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

/**
 * Updates, then attribution and licences. Several voice licences require
 * attribution wherever the work is used, so it lives where users look for
 * "about".
 */
export function AboutSection() {
  const platform = useStore((s) => s.machine?.platform);
  const [notices, setNotices] = useState(false);
  return (
    <>
      {/* Linux has no publish job, so there is nothing to install there. */}
      {(platform === "darwin" || platform === "win32") && <UpdatesGroup windows={platform === "win32"} />}
      <SettingGroup title={l10n.prefs.about}>
        <SettingRow name={l10n.prefs.thirdPartyNotices} about={l10n.prefs.thirdPartyNoticesSubtitle}>
          <Button data-action="third-party-notices" onClick={() => setNotices(true)}>
            <BadgeCheck size={15} />
            {l10n.prefs.thirdPartyNotices}
          </Button>
        </SettingRow>
        <StarRow />
      </SettingGroup>
      {notices && <ThirdPartyNotices onClose={() => setNotices(false)} />}
    </>
  );
}

/** The permanent way to star the repo: the card's own action, done once it went through. */
function StarRow() {
  const starred = useStore((s) => s.starredThisRun || starPromptOf(s.settings.starPrompt).outcome === "starred");
  return (
    <SettingRow name={l10n.starPrompt.row} about={l10n.starPrompt.rowSubtitle} words="github star support">
      <Button data-action="star-on-github" disabled={starred} onClick={() => void starNow()}>
        <Star size={15} />
        {starred ? l10n.starPrompt.rowDone : l10n.starPrompt.star}
      </Button>
    </SettingRow>
  );
}

/** Whether a newer release installs at startup, and, where the updater reads them, the early builds. */
function UpdatesGroup(props: { windows: boolean }) {
  const autoUpdate = useSetting("autoUpdateOnStart");
  const early = useSetting("earlyBuilds");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  return (
    <SettingGroup title={l10n.prefs.updates}>
      <SettingRow name={l10n.prefs.autoUpdate} about={l10n.prefs.autoUpdateSubtitle} words="update upgrade install" {...defaultOf("autoUpdateOnStart")}>
        <Switch on={autoUpdate} label={l10n.prefs.autoUpdate} data-setting="autoUpdateOnStart" onChange={(on) => save("autoUpdateOnStart", on)} />
      </SettingRow>
      {/* Only the Windows updater reads the early channel so far, so elsewhere the row would do nothing. */}
      {props.windows && (
        <SettingRow name={l10n.prefs.earlyBuilds} about={l10n.prefs.earlyBuildsSubtitle} words="beta preview nightly channel" {...defaultOf("earlyBuilds")}>
          <Switch on={early} label={l10n.prefs.earlyBuilds} data-setting="earlyBuilds" onChange={(on) => save("earlyBuilds", on)} />
        </SettingRow>
      )}
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}

/** Credits the voice in use, the voices that ask for attribution, and every component shipped with the app. */
function ThirdPartyNotices(props: { onClose: () => void }) {
  return (
    <Dialog title={l10n.prefs.thirdPartyNotices} onClose={props.onClose}>
      <div className={styles.notices} data-dialog="third-party-notices">
        <ActiveVoiceCredit />
        <Section title={l10n.prefs.noticesVoices} about={l10n.prefs.noticesVoiceModelsAreLicensed}>
          {/* Every Kokoro voice shares the model's licence, which asks for a credit. */}
          {KOKORO_VOICES.map((voice) => (
            <Entry key={voice.id} title={voiceDisplayName(voice.id)} licence={KOKORO_MODEL_LICENCE.name} detail={KOKORO_MODEL_LICENCE.attribution} />
          ))}
          {/* Each Piper voice is licensed by its own recordings. */}
          {PIPER_VOICES.map((voice) => (
            <Entry key={voice.id} title={voiceDisplayName(voice.id)} licence={voice.licence.name} detail={voice.licence.attribution} />
          ))}
        </Section>
        <Section title={l10n.prefs.noticesSoftware} about={l10n.prefs.noticesComponents}>
          {COMPONENTS.map((c) => (
            <Entry key={c.name} title={c.version ? `${c.name} ${c.version}` : c.name} licence={c.licence} detail={c.copyright} />
          ))}
        </Section>
        <p className={styles.note}>{l10n.prefs.noticesFullLicenceTexts(THIRD_PARTY_LICENCES_FILE)}</p>
      </div>
      <div className={styles.actions}>
        <Button onClick={props.onClose}>{l10n.close}</Button>
      </div>
    </Dialog>
  );
}

/**
 * The credit the licence of the voice read-aloud actually speaks in asks for:
 * the Kokoro or Piper voice the sidecar falls back to when
 * the picked one is not installed, and none while no voice is.
 */
function ActiveVoiceCredit() {
  // Read so a new pick redraws the credit; the voice spoken is what counts.
  useSetting("voiceId");
  useSetting("piperVoiceId");
  useVoice((s) => s.availability);
  const probed = useVoice((s) => s.availability.probed);
  useVoice((s) => s.probe);
  useEffect(() => {
    if (!probed) void upgradeBackend();
  }, [probed]);
  const id = activeNeuralVoice()?.id ?? "";
  const licence = id ? voiceLicence(id) : undefined;
  const body = !id
    ? l10n.prefs.noticesReadAloudNoVoice
    : !licence
      ? l10n.prefs.noticesReadAloudOutsideVoice(voiceDisplayName(id))
      : licence.attribution
        ? l10n.prefs.noticesVoiceLicensedCredit(voiceDisplayName(id), licence.name, licence.attribution)
        : l10n.prefs.noticesVoiceLicensed(voiceDisplayName(id), licence.name);
  return (
    <Section title={l10n.prefs.noticesVoiceInUse}>
      <p className={styles.body} data-voice-credit>
        {body}
      </p>
    </Section>
  );
}

function Section(props: { title: string; about?: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.title}>{props.title}</h3>
      {props.about && <p className={styles.note}>{props.about}</p>}
      {props.children}
    </section>
  );
}

/** One credited item: what it is, its licence, and its copyright or credit line. */
function Entry(props: { title: string; licence: string; detail?: string }) {
  return (
    <div className={styles.entry}>
      <div className={styles.entryTitle}>{props.title}</div>
      <div className={styles.licence}>{props.licence}</div>
      {props.detail && <div className={styles.detail}>{props.detail}</div>}
    </div>
  );
}
