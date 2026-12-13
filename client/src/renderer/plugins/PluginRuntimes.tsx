// Every installed plugin that is on, running: one hidden sandboxed frame each,
// its document the SDK and the plugin's own scripts (read from its folder by the
// main process). A plugin turned off, removed or updated is stopped, and
// started again when it comes back. Also draws what a plugin asks the operator
// through the app's own dialogs, and hands agents' tool calls on.
import { useEffect, useMemo, useRef, useState } from "react";

import { mainScripts, type InstalledPlugin } from "../../shared/plugins.ts";
import { l10n } from "../l10n.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../ui/Dialog.tsx";
import { Spacer } from "../ui/Text.tsx";
import { PluginDialog, PluginPrompt } from "./_components/PluginDialogs.tsx";
import { PluginThreadDialog } from "./_components/PluginThreadDialog.tsx";
import { loadPlugins, pluginsState, running, usePlugins } from "./_lib/plugins.ts";
import { useHostPrompt } from "./_lib/prompts.ts";
import { attachFrame, detachFrame, pingFrame, registerFrame, sendToolCall } from "./_lib/runtime.ts";
import { sandboxDocument } from "./_lib/sdk.ts";
import { frameFailed, frameStarting, frameStopped, PING_MS, watchdogTick } from "./_lib/watchdog.ts";

/**
 * The address of a plugin's document, or why it could not be read. The main
 * process serves it with the frame's own policy; as a srcdoc it would take
 * the window's, which refuses inline scripts, and no plugin would run.
 */
async function documentOf(plugin: InstalledPlugin): Promise<string> {
  const scripts = mainScripts(plugin.manifest, () => true);
  const texts: string[] = [];
  for (const path of scripts) {
    const answer = await window.commandslate.pluginHost(plugin.manifest.id, { op: "file", path, as: "text" });
    if (!answer.ok || typeof answer.value !== "string") throw new Error(answer.ok ? `${path} is not text` : answer.reason);
    texts.push(answer.value);
  }
  const url = await window.commandslate.stagePluginDocument(plugin.manifest.id, sandboxDocument(texts));
  if (!url) throw new Error(l10n.plugins.installed.tooLarge);
  return url;
}

function Runtime(props: { plugin: InstalledPlugin }) {
  const { manifest } = props.plugin;
  const [src, setSrc] = useState<string | null>(null);
  const frame = useRef<Window | null>(null);
  useEffect(() => {
    let current = true;
    frameStarting(manifest.id, Date.now());
    documentOf(props.plugin).then(
      (made) => current && setSrc(made),
      // The watchdog tries again, a few times, before it leaves it stopped with this reason.
      (e: Error) => current && frameFailed(manifest.id, e.message),
    );
    return () => {
      current = false;
      frameStopped(manifest.id);
      detachFrame(manifest.id, frame.current);
    };
  }, [props.plugin]);
  if (src === null) return null;
  return (
    <iframe
      title={manifest.name}
      sandbox="allow-scripts"
      src={src}
      style={{ display: "none" }}
      ref={(el) => {
        // Known before its document loads, so the calls its scripts make while they first run are answered.
        const win = el?.contentWindow;
        if (!win) return;
        frame.current = win;
        registerFrame(manifest.id, manifest, win);
      }}
      onLoad={(e) => {
        const win = e.currentTarget.contentWindow;
        if (!win) return;
        frame.current = win;
        attachFrame(manifest.id, manifest, win);
      }}
    />
  );
}

/** The plugins' prompts, confirms and dialogs, one at a time, in the order they were asked. */
export function HostPrompts() {
  const up = useHostPrompt();
  if (!up) return null;
  const { prompt, answer } = up;
  // Keyed by the prompt, so the next one in the queue starts afresh.
  if (prompt.kind === "dialog") return <PluginDialog key={`${prompt.pluginId}/${prompt.surface}`} prompt={prompt} onDone={answer} />;
  if (prompt.kind === "prompt")
    return (
      <PluginPrompt
        key={`${prompt.pluginId}/prompt`}
        plugin={prompt.plugin}
        title={prompt.title}
        label={prompt.label}
        placeholder={prompt.placeholder}
        value={prompt.value}
        multiline={prompt.multiline}
        onDone={answer}
      />
    );
  if (prompt.kind === "confirm") {
    return (
      <Dialog title={prompt.title || prompt.plugin} onClose={() => answer(false)}>
        <DialogBody>{prompt.body}</DialogBody>
        <DialogActions>
          <Spacer />
          <Button onClick={() => answer(false)}>{l10n.cancel}</Button>
          <Button variant="primary" onClick={() => answer(true)}>
            {prompt.confirm || l10n.plugins.installed.confirm}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }
  return (
    <PluginThreadDialog
      heading={prompt.heading}
      title={prompt.title}
      subtitle={prompt.subtitle}
      brief={prompt.brief}
      rememberKey={prompt.rememberKey}
      repos={prompt.repos}
      briefFrom={prompt.briefRequest ? { plugin: prompt.pluginId, ...prompt.briefRequest } : undefined}
      briefPlaceholder={prompt.briefPlaceholder}
      onDone={(threadId) => answer(threadId)}
    />
  );
}

export function PluginRuntimes() {
  const installed = usePlugins((s) => s.installed);
  const generations = usePlugins((s) => s.generations);
  // A plugin with no logic (one that only brings themes or backdrops) has nothing to run.
  const on = useMemo(() => running({ ...pluginsState(), installed }).filter((p) => p.runs !== false), [installed]);
  useEffect(() => {
    void loadPlugins();
    return window.commandslate.onEvent((event) => {
      if (event.type === "pluginsChanged") void loadPlugins();
      if (event.type === "pluginToolCall") sendToolCall(event.call);
    });
  }, []);
  // The watchdog's look at every frame: one still being built or loading counts too.
  useEffect(() => {
    const timer = window.setInterval(() => watchdogTick(Date.now(), pingFrame), PING_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <>
      {on.map((plugin) => (
        // A new install of the same plugin is a new frame, and so is each restart (watchdog.ts). A hung
        // frame the watchdog gave up on keeps running, as stuck as it is, until Restart in Settings.
        <Runtime key={`${plugin.manifest.id}@${plugin.manifest.version}:${plugin.installedAt}#${generations[plugin.manifest.id] ?? 0}`} plugin={plugin} />
      ))}
      <HostPrompts />
    </>
  );
}
