// An installed plugin's page, as the view in the window's middle: its surface
// once the plugin has rendered it, else the page's bar over a short note.
import { l10n } from "../l10n.ts";
import { View } from "../shell/View.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { PluginSurface } from "./_components/PluginSurface.tsx";
import { surfaceKey, usePlugins } from "./_lib/plugins.ts";

export function PluginPage(props: { plugin: string; page: string }) {
  const spec = usePlugins((s) => s.installed?.find((p) => p.manifest.id === props.plugin && p.enabled)?.manifest.contributes?.pages?.find((x) => x.id === props.page));
  const drawn = usePlugins((s) => "root" in (s.surfaces[surfaceKey(props.plugin, props.page)]?.components ?? {}));
  const error = usePlugins((s) => s.errors[props.plugin]);
  if (spec && drawn) return <PluginSurface key={`${props.plugin}/${props.page}`} plugin={props.plugin} surface={props.page} />;
  return (
    <View title={spec?.title ?? ""}>
      <EmptyState>{!spec ? l10n.plugins.installed.pageMissing : error ? error : ""}</EmptyState>
    </View>
  );
}
