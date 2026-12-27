// The teammate form: who it is (face, name, colour), what it is for (its
// intent, and more instructions when wanted), what it runs on, and whether
// it starts threads on its own. A new teammate starts from a role.
import { Check, ChevronDown, ChevronRight, Pencil } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { TeammateSettings } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ModelPicker } from "../../providers/ModelPicker.tsx";
import { picked, threadsOnly, useSpaceTuning, type TuningPick } from "../../providers/providers.ts";
import { closeTeamForm, saveTeammate, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { blankDraft, draftOf, editsOf, fromRole, fromScratch, holdsReadOnly, nameOf, roleWords, valuesOf, type Draft } from "../_lib/draft.ts";
import { ColourPicker } from "./ColourPicker.tsx";
import { Face } from "./Face.tsx";
import { FaceBuilder } from "./FaceBuilder.tsx";
import { RolePicker } from "./RolePicker.tsx";
import styles from "./TeammateForm.module.scss";

function Section(props: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>{props.title}</h3>
      {props.hint && <p className={styles.hint}>{props.hint}</p>}
      {props.children}
    </section>
  );
}

/** [teammate] is the one being changed; null makes a new one, from [role]'s preset when it names one. */
export function TeammateForm(props: { teammate: TeammateSettings | null; role?: string }) {
  const isNew = props.teammate === null;
  const roles = useStore((s) => s.teamRoles);
  const providers = useStore((s) => s.providers);
  // An engine from before trun2 runs a teammate on Claude Code alone.
  const everyHarness = useStore((s) => s.status?.capabilities?.includes("trun2") ?? false);
  const space = useSpaceTuning();
  // A new teammate starts on the space's default agent where it can run one, and on the role asked for.
  const [draft, setDraft] = useState<Draft>(() => {
    if (props.teammate) return draftOf(props.teammate);
    const blank = blankDraft(everyHarness || space?.provider === "claude" ? space : null);
    const role = roles.find((r) => r.key === props.role);
    return role ? fromRole(blank, role) : blank;
  });
  // The roles are read as the form opens: the one asked for is put on once they come.
  const [pendingRole, setPendingRole] = useState(() => (isNew && props.role && !roles.some((r) => r.key === props.role) ? props.role : null));
  if (pendingRole) {
    const role = roles.find((r) => r.key === pendingRole);
    if (role) {
      setPendingRole(null);
      setDraft((was) => (was.role === null ? fromRole(was, role) : was));
    }
  }
  const [faceOpen, setFaceOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => !isNew && Boolean(props.teammate?.style || props.teammate?.mayDo));
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const set = (change: Partial<Draft>) => setDraft((was) => ({ ...was, ...change }));
  const provider = providers.find((p) => p.id === draft.providerId);
  const tuning = { provider: draft.providerId, model: draft.model, effort: draft.effort };
  const pickModel = (pick: TuningPick) => {
    const next = picked(tuning, pick, providers);
    set({ providerId: next.provider, model: next.model, effort: next.effort });
  };

  // A teammate that only reads runs on any harness; where the harness can't hold it to that, its brief asks it to.
  const edits = editsOf(draft, roles);
  const askedReadOnly = provider && !edits && !holdsReadOnly(provider.id) ? l10n.teamHarnessReadOnly(provider.name) : undefined;

  const name = nameOf(draft);
  const ready = name !== "" && draft.intent.trim() !== "" && !saving;
  const save = () => {
    setSaving(true);
    setRefused(null);
    saveTeammate(valuesOf(draft)).catch((e: Error) => {
      setRefused(e.message);
      setSaving(false);
    });
  };

  return (
    <div className={styles.page}>
    <div className={styles.scroll}>
      <div className={styles.form} data-part="teammate-form">
        {isNew && roles.length > 0 && (
          <section className={styles.section}>
            <Eyebrow>{l10n.teamStartFromRole}</Eyebrow>
            <RolePicker roles={roles} picked={draft.role} onPick={(role) => setDraft((was) => (role ? fromRole(was, role) : fromScratch(was)))} />
          </section>
        )}

        <div className={styles.who}>
          <Face face={draft.face} hue={draft.hue} size={72} />
          <Field
            className={styles.name}
            aria-label={l10n.teammateName}
            placeholder={draft.role ? roleWords(draft.role).name : l10n.teamRoles.scoper.name}
            value={draft.name}
            data-field="name"
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>

        <div className={styles.look}>
          <span className={styles.label}>{l10n.teamColour}</span>
          <div className={styles.colours}>
            <ColourPicker hue={draft.hue} onPick={(hue) => set({ hue })} />
          </div>
          <Button aria-pressed={faceOpen} data-action="edit-face" onClick={() => setFaceOpen(!faceOpen)}>
            <Pencil size={13} />
            {l10n.teamEditFace}
          </Button>
        </div>
        {faceOpen && <FaceBuilder face={draft.face} hue={draft.hue} onChange={(face) => set({ face })} />}

        <Section title={l10n.teamIntent} hint={l10n.teamIntentHint}>
          <TextArea rows={4} placeholder={l10n.teamIntentPlaceholder} value={draft.intent} data-field="intent" onChange={(e) => set({ intent: e.target.value })} />
        </Section>

        <div className={styles.look}>
          <span className={styles.label}>{l10n.teamModel}</span>
          <ModelPicker barred={threadsOnly} oneAgent={!everyHarness} tuning={provider ? tuning : null} onPick={pickModel} />
        </div>
        {askedReadOnly && (
          <p className={styles.note} data-note="harness-read-only">
            {askedReadOnly}
          </p>
        )}

        <section className={styles.more}>
          <button className={styles.moreHead} aria-expanded={moreOpen} data-action="more-instructions" onClick={() => setMoreOpen(!moreOpen)}>
            <span className={styles.moreTitle}>{l10n.teamMoreInstructions}</span>
            {moreOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
          {moreOpen && (
            <div className={styles.moreBody}>
              <Section title={l10n.teamMayDo} hint={l10n.teamMayDoHint}>
                <TextArea placeholder={l10n.teamMayDoPlaceholder} value={draft.mayDo} data-field="mayDo" onChange={(e) => set({ mayDo: e.target.value })} />
              </Section>
              <Section title={l10n.teamStyle} hint={l10n.teamStyleHint}>
                <TextArea placeholder={l10n.teamStylePlaceholder} value={draft.style} data-field="style" onChange={(e) => set({ style: e.target.value })} />
              </Section>
            </div>
          )}
        </section>

        {!edits && <p className={styles.note}>{l10n.teamReadOnlyRole}</p>}
        {/* Every role may start threads; off, a role that never offers them goes back to that. */}
        <Checkbox
          checked={draft.threadStart === "auto"}
          data-action="starts-threads"
          onChange={(auto) => set({ threadStart: auto ? "auto" : roles.find((r) => r.key === draft.role)?.threadStart === "never" ? "never" : "propose" })}
        >
          {l10n.teamStartsThreads}
        </Checkbox>

      </div>
    </div>
      {/* Pinned under the form, the whole width, so Save is always in reach. */}
      <footer className={styles.foot}>
        <div className={styles.footRow}>
          <span className={styles.footNote}>{refused ? <Refusal>{refused}</Refusal> : draft.intent.trim() === "" ? l10n.teamWriteIntent : l10n.teamRunsHere}</span>
          <Button variant="quiet" data-action="cancel-teammate" onClick={closeTeamForm}>
            {l10n.cancel}
          </Button>
          <Button variant="primary" size="large" disabled={!ready} data-action="save-teammate" onClick={save}>
            <Check size={15} />
            {isNew ? l10n.addTeammate : l10n.save}
          </Button>
        </div>
      </footer>
    </div>
  );
}
