// Settings > Plugins: the plugins installed from a .zip or a git repo. Each has its switch, a
// one-line summary with the rest (what it adds and can reach) in Details,
// its own settings (a secret one goes to the encrypted
// store and is never shown again), why it stopped if it did, and Remove.
import { Bot, FolderGit2, GitBranch, Info, Trash2, Upload } from "lucide-react";
import { useEffect, useState } from "react";

import maintainPrompt from "../../../../../prompts/plugins/maintain.md?raw";
import { isFolderSource, isGitSource, type InstalledPlugin, type PluginManifest, type PluginSetting } from "../../../shared/plugins.ts";
import { l10n } from "../../l10n.ts";
import { loadPlugins, settingsOf, usePlugins } from "../../plugins/_lib/plugins.ts";
import { reach } from "../../plugins/_lib/reach.ts";
import { emitTo } from "../../plugins/_lib/runtime.ts";
import { setPluginOn, showPluginPages } from "../../plugins/_lib/switches.ts";
import { restartPlugin } from "../../plugins/_lib/watchdog.ts";
import { getState, notify, saveWorkspace, showSettings, startPluginThread } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import styles from "./InstalledPluginsGroup.module.scss";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

const w = l10n.plugins.installed;

const host = (plugin: string, call: Parameters<typeof window.commandslate.pluginHost>[1]) =>
  window.commandslate.pluginHost(plugin, call).then((answer) => {
    if (!answer.ok) throw new Error(answer.reason);
    return answer.value;
  });

/** One setting of a plugin, saved as it changes; the plugin is told. */
function PluginSetting(props: { plugin: InstalledPlugin; spec: PluginSetting; value: unknown; onSaved: (key: string, value: unknown) => void }) {
  const { spec, plugin } = props;
  const id = plugin.manifest.id;
  const [draft, setDraft] = useState("");
  const [secretSet, setSecretSet] = useState<boolean | null>(null);
  useEffect(() => {
    if (spec.type !== "secret") return;
    void host(id, { op: "secretGet", key: spec.key }).then(
      (v) => setSecretSet(typeof v === "string" && v !== ""),
      () => setSecretSet(false),
    );
  }, [id, spec.key, spec.type]);

  const saveSecret = (value: string | null) =>
    void host(id, { op: "secretSet", key: spec.key, value }).then(() => {
      setSecretSet(value !== null);
      setDraft("");
      emitTo(id, "settings", null);
    });

  const control = (() => {
    switch (spec.type) {
      case "boolean":
        return <Switch on={props.value === true} label={spec.label} onChange={(on) => props.onSaved(spec.key, on)} />;
      case "select":
        return <Select label={spec.label} value={String(props.value ?? "")} options={spec.options ?? []} onChange={(v) => props.onSaved(spec.key, v)} />;
      case "secret":
        return secretSet ? (
          <div className={styles.inline}>
            <span className={styles.saved}>{w.secretSet}</span>
            <Button variant="subtle" onClick={() => saveSecret(null)}>
              {w.clear}
            </Button>
          </div>
        ) : (
          <Field
            type="password"
            value={draft}
            placeholder={w.secretPlaceholder}
            aria-label={spec.label}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => draft.trim() && saveSecret(draft.trim())}
            onKeyDown={(e) => e.key === "Enter" && draft.trim() && saveSecret(draft.trim())}
          />
        );
      default:
        return <Field value={String(props.value ?? "")} aria-label={spec.label} onChange={(e) => props.onSaved(spec.key, e.target.value)} />;
    }
  })();
  return (
    <SettingRow name={spec.label} about={spec.description}>
      {control}
    </SettingRow>
  );
}

function PluginSettings(props: { plugin: InstalledPlugin }) {
  const { plugin } = props;
  const specs = plugin.manifest.contributes?.settings ?? [];
  const [values, setValues] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    void settingsOf(plugin).then(setValues);
  }, [plugin]);
  if (specs.length === 0 || values === null) return null;
  const saved = (key: string, value: unknown) => {
    const next = { ...values, [key]: value };
    setValues(next);
    const plain = Object.fromEntries(specs.filter((s) => s.type !== "secret").map((s) => [s.key, next[s.key]]));
    void host(plugin.manifest.id, { op: "storageSet", key: "__settings", value: plain }).then(() => emitTo(plugin.manifest.id, "settings", plain));
  };
  return (
    <div className={styles.settings}>
      {specs.map((spec) => (
        <PluginSetting key={spec.key} plugin={plugin} spec={spec} value={values[spec.key]} onSaved={saved} />
      ))}
    </div>
  );
}

/** A plugin in full: what it says it does, who made it, what it adds and what it can reach. */
function PluginDetails(props: { plugin: InstalledPlugin; onClose: () => void }) {
  const { manifest } = props.plugin;
  const c = manifest.contributes ?? {};
  const offers = w.contributes(c.pages?.length ?? 0, c.deckWidgets?.length ?? 0, c.agentTools?.length ?? 0, c.themes?.length ?? 0, c.backdrops?.length ?? 0);
  const reaches = reach(manifest);
  return (
    <Dialog title={l10n.plugins.labelVersion(manifest.name, manifest.version)} onClose={props.onClose}>
      {manifest.description && <DialogBody>{manifest.description}</DialogBody>}
      {props.plugin.bundled && !props.plugin.source && <Note>{w.included}</Note>}
      {manifest.author && <Note>{w.by(manifest.author)}</Note>}
      {offers && (
        <>
          <Eyebrow>{w.adds}</Eyebrow>
          <Note>{offers}</Note>
        </>
      )}
      {reaches.length > 0 && (
        <>
          <Eyebrow>{w.permissions}</Eyebrow>
          <ul className={styles.reach}>
            {reaches.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </>
      )}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.close}</Button>
      </DialogActions>
    </Dialog>
  );
}

/** `owner/repo` of a git URL, for the source line; the URL itself when it has no such path. */
const repoName = (url: string) => /[:/]([^/:]+\/[^/]+?)(\.git)?\/?$/.exec(url)?.[1] ?? url;

/** A folder's own name, for a Mod Space mod's source line. */
const leafName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;

/** prompts/plugins/maintain.md with its slots filled. */
const maintainBrief = (slots: Record<string, string>) => maintainPrompt.replace(/\{\{(\w+)\}\}/g, (all, key: string) => slots[key] ?? all).trim();

/** A repo URL and an optional branch or tag, for installing from git or publishing to it. */
function GitDialog(props: {
  title: string;
  about?: string;
  action: string;
  busy: string;
  url?: string;
  gitRef?: string;
  onRun: (url: string, ref: string | undefined) => Promise<string | null>;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(props.url ?? "");
  const [ref, setRef] = useState(props.gitRef ?? "");
  const [running, setRunning] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const run = async () => {
    setRunning(true);
    setRefused(null);
    const why = await props.onRun(url.trim(), ref.trim() || undefined).finally(() => setRunning(false));
    if (why) setRefused(why);
    else props.onClose();
  };
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      {props.about && <DialogBody>{props.about}</DialogBody>}
      <label className={styles.field}>
        <span className={styles.label}>{w.gitUrl}</span>
        <Field
          value={url}
          autoFocus
          placeholder="https://gitlab.com/group/plugin.git"
          data-field="plugin-git-url"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && url.trim() && !running && void run()}
        />
        <span className={styles.hint}>{w.gitUrlHelp}</span>
      </label>
      <label className={styles.field}>
        <span className={styles.label}>{w.gitRef}</span>
        <Field value={ref} placeholder="main" data-field="plugin-git-ref" onChange={(e) => setRef(e.target.value)} />
        <span className={styles.hint}>{w.gitRefHelp}</span>
      </label>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button variant="subtle" onClick={props.onClose}>
          {l10n.cancel}
        </Button>
        <Button disabled={running || !url.trim()} data-action="plugin-git-run" onClick={() => void run()}>
          {running ? props.busy : props.action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** A git-installed plugin's repo, or a Mod Space mod's folder, its follow switch, Update, and (from a repo) Maintain with an agent. */
function PluginSource(props: { plugin: InstalledPlugin; onRefused: (why: string | null) => void }) {
  const { plugin } = props;
  const { manifest, source } = plugin;
  const [updating, setUpdating] = useState(false);
  if (!source) return null;
  const update = async () => {
    props.onRefused(null);
    setUpdating(true);
    const out = await window.commandslate.updatePluginFromGit(manifest.id).finally(() => setUpdating(false));
    if (!out.ok) return props.onRefused(out.reason);
    await loadPlugins();
    notify("success", [out.updated ? w.updated(manifest.name) : w.upToDate(manifest.name)]);
  };
  const maintain = async () => {
    if (!isGitSource(source)) return;
    props.onRefused(null);
    const s = getState();
    const space = s.workspaces.find((ws) => ws.workspaceDir === s.workspaceDir);
    if (!s.workspaceDir || !space?.root) return props.onRefused(w.maintainNoSpace);
    const out = await window.commandslate.checkoutPluginRepo(manifest.id, space.root);
    if (!out.ok) return props.onRefused(out.reason);
    if (!space.folders.includes(out.path)) await saveWorkspace(s.workspaceDir, { folders: [...space.folders, out.path] });
    if (!source.follow) await window.commandslate.setPluginFollow(manifest.id, true);
    const brief = maintainBrief({ name: manifest.name, id: manifest.id, repo: source.git, path: out.path, branch: source.ref ?? "main" });
    showSettings(false);
    // On the clone itself, so what the agent commits is on the branch the plugin follows.
    await startPluginThread({ title: w.maintainTitle(manifest.name), brief, repos: [out.path], checkout: "local" });
  };
  return (
    <div className={styles.source} data-plugin-source={manifest.id}>
      {isFolderSource(source) ? (
        <span className={styles.repo} title={source.folder}>
          <FolderGit2 size={14} aria-hidden />
          <span className={styles.repoText}>{w.folderSource(leafName(source.folder), source.commit)}</span>
        </span>
      ) : (
        <span className={styles.repo} title={source.git}>
          <GitBranch size={14} aria-hidden />
          <span className={styles.repoText}>{w.source(repoName(source.git), source.ref, source.commit)}</span>
        </span>
      )}
      <div className={styles.inline}>
        <label className={styles.follow} title={isFolderSource(source) ? w.folderFollowAbout : w.followAbout}>
          {w.follow}
          <Switch
            on={source.follow}
            label={w.follow}
            data-setting={`plugin.follow.${manifest.id}`}
            onChange={(on) => void window.commandslate.setPluginFollow(manifest.id, on).then(() => loadPlugins())}
          />
        </label>
        <Button variant="subtle" disabled={updating} data-action={`plugin-update-${manifest.id}`} onClick={() => void update()}>
          {updating ? w.updating : w.update}
        </Button>
        {isGitSource(source) && (
          <Button variant="subtle" title={w.maintainAbout} data-action={`plugin-maintain-${manifest.id}`} onClick={() => void maintain()}>
            <Bot size={14} aria-hidden />
            {w.maintain}
          </Button>
        )}
      </div>
    </div>
  );
}

export function InstalledPluginsGroup() {
  const installed = usePlugins((s) => s.installed);
  const errors = usePlugins((s) => s.errors);
  const stalled = usePlugins((s) => s.stalled);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [removing, setRemoving] = useState<InstalledPlugin | null>(null);
  const [details, setDetails] = useState<InstalledPlugin | null>(null);
  const [fromGit, setFromGit] = useState(false);
  const [publishing, setPublishing] = useState<InstalledPlugin | null>(null);
  const [removedBundled, setRemovedBundled] = useState<{ id: string; name: string }[]>([]);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    void window.commandslate.removedBundledPlugins().then(setRemovedBundled, () => setRemovedBundled([]));
  }, [installed]);

  const restoreIncluded = async () => {
    setRefused(null);
    setRestoring(true);
    try {
      const restored = await window.commandslate.restoreBundledPlugins();
      for (const id of restored) await showPluginPages(id);
      await loadPlugins();
      if (restored.length > 0) notify("success", [w.restoredIncluded(restored.length)]);
    } catch (e) {
      setRefused(e instanceof Error ? e.message : String(e));
    } finally {
      setRestoring(false);
    }
  };

  const installFromGit = async (url: string, ref: string | undefined) => {
    const made = await window.commandslate.installPluginFromGit(url, ref);
    if (!made.ok) return `${w.installFailed} ${made.reason}`;
    await showPluginPages(made.plugin.manifest.id);
    await loadPlugins();
    notify("success", [w.installed(made.plugin.manifest.name)]);
    return null;
  };

  const publish = (plugin: InstalledPlugin) => async (url: string, ref: string | undefined) => {
    const out = await window.commandslate.publishPluginToGit(plugin.manifest.id, url, ref);
    if (!out.ok) return out.reason;
    await loadPlugins();
    notify("success", [w.published(plugin.manifest.name, out.commit)]);
    return null;
  };

  const install = async () => {
    setRefused(null);
    const [source] = await window.commandslate.pickFiles({ message: w.install, prompt: w.install });
    if (!source) return;
    setBusy(true);
    try {
      const made = await window.commandslate.installPlugin(source);
      if (!made.ok) return setRefused(`${w.installFailed} ${made.reason}`);
      await showPluginPages(made.plugin.manifest.id);
      await loadPlugins();
      notify("success", [w.installed(made.plugin.manifest.name)]);
    } finally {
      setBusy(false);
    }
  };

  const attempt = (run: () => Promise<unknown>) => {
    setRefused(null);
    run().then(
      () => loadPlugins(),
      (e: unknown) => setRefused(e instanceof Error ? e.message : String(e)),
    );
  };

  return (
    <SettingGroup
      title={w.heading}
      action={
        <div className={styles.inline}>
          {removedBundled.length > 0 && (
            <Button variant="subtle" disabled={restoring} data-action="plugin-restore-included" onClick={() => void restoreIncluded()}>
              {w.restoreIncluded}
            </Button>
          )}
          <Button variant="subtle" data-action="plugin-install-git" onClick={() => setFromGit(true)}>
            {w.fromGit}
          </Button>
          <Button variant="subtle" disabled={busy} data-action="plugin-install" onClick={() => void install()}>
            {busy ? w.installing : w.install}
          </Button>
        </div>
      }
    >
      <Note>{w.about}</Note>
      {installed && installed.length === 0 && <Note>{w.empty}</Note>}
      {(installed ?? []).map((plugin) => {
        const { manifest } = plugin;
        const error = errors[manifest.id];
        return (
          <div key={manifest.id} className={styles.plugin} data-plugin={manifest.id}>
            <SettingRow
              name={l10n.plugins.labelVersion(manifest.name, manifest.version)}
              about={manifest.description ? <span className={styles.summary}>{manifest.description}</span> : undefined}
            >
              <div className={styles.controls}>
                <IconButton title={w.details} aria-label={w.details} data-action={`plugin-details-${manifest.id}`} onClick={() => setDetails(plugin)}>
                  <Info size={16} />
                </IconButton>
                <IconButton title={w.publish} aria-label={w.publish} data-action={`plugin-publish-${manifest.id}`} onClick={() => setPublishing(plugin)}>
                  <Upload size={16} />
                </IconButton>
                <IconButton title={w.remove} aria-label={w.remove} data-action={`plugin-remove-${manifest.id}`} onClick={() => setRemoving(plugin)}>
                  <Trash2 size={16} />
                </IconButton>
                <Switch on={plugin.enabled} label={w.enabled(manifest.name)} data-setting={`plugin.installed.${manifest.id}`} onChange={(on) => attempt(() => setPluginOn(manifest.id, on))} />
              </div>
            </SettingRow>
            <PluginSource plugin={plugin} onRefused={setRefused} />
            {plugin.bundled && !plugin.source && (
              <div className={styles.source} data-plugin-bundled={manifest.id}>
                <span className={styles.repo}>{w.included}</span>
              </div>
            )}
            {plugin.enabled && error && (
              <div className={styles.inline}>
                <Refusal>{error}</Refusal>
                {/* A plugin the watchdog gave up on, or one that logged an error: either may come right on a fresh frame. */}
                {(stalled[manifest.id] !== undefined || plugin.runs !== false) && (
                  <Button variant="subtle" data-action={`plugin-restart-${manifest.id}`} onClick={() => restartPlugin(manifest.id)}>
                    {w.restart}
                  </Button>
                )}
              </div>
            )}
            {plugin.enabled && <PluginSettings plugin={plugin} />}
          </div>
        );
      })}
      {refused && <Refusal>{refused}</Refusal>}
      {details && <PluginDetails plugin={details} onClose={() => setDetails(null)} />}
      {fromGit && <GitDialog title={w.fromGit} action={w.gitInstall} busy={w.installing} onRun={installFromGit} onClose={() => setFromGit(false)} />}
      {publishing && (
        <GitDialog
          title={w.publish}
          about={w.publishAbout(publishing.manifest.name)}
          action={w.publish}
          busy={w.publishing}
          url={isGitSource(publishing.source) ? publishing.source.git : undefined}
          gitRef={isGitSource(publishing.source) ? publishing.source.ref : undefined}
          onRun={publish(publishing)}
          onClose={() => setPublishing(null)}
        />
      )}
      {removing && (
        <Confirm
          title={w.remove}
          body={w.removeConfirm(removing.manifest.name)}
          action={w.remove}
          danger
          onConfirm={() => window.commandslate.removePlugin(removing.manifest.id).then(() => loadPlugins())}
          onClose={() => setRemoving(null)}
        />
      )}
    </SettingGroup>
  );
}
