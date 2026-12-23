// Settings > Local models (lmod1): the models Ollama runs on
// this computer, or on a paired one, for the Slate agent. What is installed,
// what fits the computer's memory, and downloads, which the engine runs, so
// they carry on with the page closed.
import { Download, ExternalLink, RotateCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { LocalModelActionRequest, LocalModelsReply, ModelPull } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { ask, loadProviders } from "../../store.ts";
import { ModelLogo } from "../../providers/ProviderLogo.tsx";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Progress } from "../../ui/Progress.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import styles from "./LocalModelsSection.module.scss";
import { PerComputer } from "./PerComputer.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.localModels;

type Act = (action: LocalModelActionRequest["action"], model?: string) => Promise<void>;

/** The computer's models, read again quickly while one downloads; and what is done to them. */
function useLocalModels(environmentId?: string) {
  const [value, setValue] = useState<LocalModelsReply | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  // The model menu lists what is installed here, so it is read again when that changes.
  const listed = useRef<string | null>(null);
  const take = useCallback(
    (reply: LocalModelsReply) => {
      setValue(reply);
      const now = reply.installed.map((m) => m.name).join("\n");
      if (!environmentId && listed.current !== null && listed.current !== now) void loadProviders();
      listed.current = now;
    },
    [environmentId],
  );
  const downloading = value?.pulls.some((p) => !p.error) ?? false;
  useEffect(() => {
    let current = true;
    const read = () =>
      ask({ type: "localModels" }, "localModels", environmentId).then(
        (reply) => current && take(reply),
        (e: Error) => current && setRefused(e.message),
      );
    void read();
    const timer = window.setInterval(read, downloading ? 1000 : 4000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [downloading, environmentId, take]);
  const act: Act = async (action, model) => {
    setRefused(null);
    take(await ask({ type: "localModelAction", action, model }, "localModels", environmentId));
  };
  /** [act], with a refusal shown on the page. */
  const tell: Act = (action, model) => act(action, model).catch((e: Error) => setRefused(e.message));
  return { value, refused, act, tell };
}

export function LocalModelsSection() {
  return (
    <PerComputer about={t.computerAbout} aboutHost={t.computerOnHost}>
      {(host) => <ComputerModels environmentId={host?.id} computer={host?.name} />}
    </PerComputer>
  );
}

function ComputerModels(props: { environmentId?: string; computer?: string }) {
  const { value, refused, act, tell } = useLocalModels(props.environmentId);
  const [removing, setRemoving] = useState<{ name: string; bytes: number } | null>(null);
  const [starting, setStarting] = useState(false);
  const state = value?.state;
  useEffect(() => {
    if (state === "running") setStarting(false);
  }, [state]);

  return (
    <>
      <Note>{props.computer ? t.introOn(props.computer) : t.intro}</Note>
      {state === "missing" && (
        <SettingGroup>
          <SettingRow name={t.needsOllama} about={t.needsOllamaAbout} words="ollama install">
            <a className={styles.link} href="https://ollama.com/download" target="_blank" rel="noreferrer" data-action="get-ollama">
              {t.getOllama}
              <ExternalLink size={13} />
            </a>
          </SettingRow>
        </SettingGroup>
      )}
      {state === "stopped" && (
        <SettingGroup>
          <SettingRow name={t.stopped} about={t.stoppedAbout} words="ollama start">
            <Button variant="primary" disabled={starting} data-action="start-ollama" onClick={() => (setStarting(true), void act("start").catch(() => setStarting(false)))}>
              {starting ? t.starting : t.start}
            </Button>
          </SettingRow>
        </SettingGroup>
      )}
      {value && value.agent !== "ready" && <Refusal>{value.agent === "missing" ? t.agentMissing : t.agentElsewhere}</Refusal>}
      {value && state === "running" && <Models value={value} act={tell} onRemove={setRemoving} />}
      {refused && <Refusal>{refused}</Refusal>}
      {removing && (
        <Confirm
          title={t.removeTitle(removing.name)}
          body={t.removeBody(formatBytes(removing.bytes))}
          action={t.removeAction}
          danger
          onConfirm={() => act("delete", removing.name)}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

function Models(props: { value: LocalModelsReply; act: Act; onRemove: (model: { name: string; bytes: number }) => void }) {
  const { value, act } = props;
  const [typed, setTyped] = useState("");
  const pulling = (name: string) => value.pulls.some((p) => p.name === name);
  const suggested = value.suggested.filter((m) => m.fit !== "tooBig" && !pulling(m.name));
  const best = suggested.find((m) => m.fit === "good")?.name;
  const download = () => {
    if (!typed.trim()) return;
    void act("pull", typed);
    setTyped("");
  };
  return (
    <>
      {value.pulls.length > 0 && (
        <SettingGroup title={t.downloads}>
          {value.pulls.map((pull) => (
            <PullRow key={pull.name} pull={pull} act={act} />
          ))}
        </SettingGroup>
      )}
      {value.installed.length > 0 && (
        <SettingGroup title={t.installed}>
          {value.installed.map((m) => (
            <SettingRow
              key={m.name}
              logo={<ModelLogo agent="slate" model={m.name} size={20} />}
              name={m.name}
              about={[m.parameters && t.parameters(m.parameters), formatBytes(m.bytes), !m.tools && t.noTools].filter(Boolean).join(" · ")}
              words="local model ollama"
            >
              <IconButton title={t.remove(m.name)} aria-label={t.remove(m.name)} data-action="delete-model" data-model={m.name} onClick={() => props.onRemove(m)}>
                <Trash2 size={14} />
              </IconButton>
            </SettingRow>
          ))}
        </SettingGroup>
      )}
      <SettingGroup title={t.suggested} note={t.suggestedNote(formatBytes(value.memoryBytes))}>
        {suggested.map((m) => (
          <SettingRow
            key={m.name}
            logo={<ModelLogo agent="slate" model={m.name} size={20} />}
            name={m.name}
            about={[formatBytes(m.bytes), m.name === best && t.best, m.fit === "tight" && t.tight].filter(Boolean).join(" · ")}
            words="local model ollama download"
          >
            <Button variant={m.name === best ? "primary" : undefined} aria-label={t.downloadModel(m.name)} data-action="download-model" data-model={m.name} onClick={() => void act("pull", m.name)}>
              <Download size={14} />
              {t.download}
            </Button>
          </SettingRow>
        ))}
        <SettingBlock name={t.other} about={t.otherAbout} words="hugging face gguf ollama link">
          <div className={styles.other}>
            <Field
              value={typed}
              aria-label={t.other}
              placeholder={t.otherPlaceholder}
              spellCheck={false}
              data-field="other-model"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && download()}
            />
            <Button disabled={!typed.trim()} data-action="download-other" onClick={download}>
              <Download size={14} />
              {t.download}
            </Button>
          </div>
        </SettingBlock>
      </SettingGroup>
    </>
  );
}

/** A download under way with its bar and Cancel, or one that failed with why, Try again and Dismiss. */
function PullRow(props: { pull: ModelPull; act: Act }) {
  const { pull, act } = props;
  const fraction = pull.total > 0 ? pull.received / pull.total : null;
  const cancel = pull.error ? t.dismiss(pull.name) : t.cancel(pull.name);
  const about = pull.error ? (
    <span className={styles.failed}>{pull.error}</span>
  ) : (
    <>
      {fraction === null ? t.preparing : t.progress(formatBytes(pull.received), formatBytes(pull.total), Math.floor(fraction * 100))}
      <Progress fraction={fraction} label={t.downloading} />
    </>
  );
  return (
    <SettingRow logo={<ModelLogo agent="slate" model={pull.name} size={20} />} name={pull.name} about={about} words="download">
      {pull.error && (
        <Button data-action="retry-model" onClick={() => void act("pull", pull.name)}>
          <RotateCw size={14} />
          {t.retry}
        </Button>
      )}
      <IconButton title={cancel} aria-label={cancel} data-action="cancel-model" data-model={pull.name} onClick={() => void act("cancel", pull.name)}>
        <X size={14} />
      </IconButton>
    </SettingRow>
  );
}
