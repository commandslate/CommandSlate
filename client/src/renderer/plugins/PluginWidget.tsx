// An installed plugin's deck widget, as a deck tab's body: its surface once the
// plugin has rendered it, else a short note. The plugin hears `widgetShown` and
// `widgetHidden` so it renders only what is on screen.
import { useEffect } from "react";

import { l10n } from "../l10n.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { PluginSurface } from "./_components/LazyPluginSurface.ts";
import { surfaceKey, usePlugins } from "./_lib/plugins.ts";
import { emitTo } from "./_lib/runtime.ts";

export function PluginWidget(props: { plugin: string; widget: string }) {
  const known = usePlugins((s) =>
    Boolean(s.installed?.find((p) => p.enabled && p.manifest.id === props.plugin)?.manifest.contributes?.deckWidgets?.some((w) => w.id === props.widget)),
  );
  const drawn = usePlugins((s) => "root" in (s.surfaces[surfaceKey(props.plugin, props.widget)]?.components ?? {}));
  const error = usePlugins((s) => s.errors[props.plugin]);
  useEffect(() => {
    emitTo(props.plugin, "widgetShown", { widget: props.widget });
    return () => emitTo(props.plugin, "widgetHidden", { widget: props.widget });
  }, [props.plugin, props.widget]);
  if (known && drawn) return <PluginSurface plugin={props.plugin} surface={props.widget} />;
  return <EmptyState>{!known ? l10n.plugins.installed.pageMissing : (error ?? l10n.plugins.installed.loading)}</EmptyState>;
}
