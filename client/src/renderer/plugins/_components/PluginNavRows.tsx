// The thread list's rows for installed plugins' pages: each page that asks for
// one, with its mark (a glyph drawn as the app's own, else its icon) and the
// count its plugin last gave; under a space, the marks it gave for that space's
// dir ([spaceDir]: the trackers it shows there). Under a space ([space]), only the pages shown
// there; a page opens on that space, so another space's row opens the space
// first ([onOpen]).
import { useMemo } from "react";

import type { PluginPageSpec } from "../../../shared/plugins.ts";
import { pluginPageKey, pluginPageShownIn } from "../../lib/pluginPages.ts";
import { useHiddenPluginPages } from "../../lib/settings.ts";
import { NavRow } from "../../sidebar/NavRow.tsx";
import { showView, useStore } from "../../store.ts";
import { GlyphMark } from "../../ui/SurfaceMark.tsx";
import { PluginIcon } from "../_lib/iconSpec.tsx";
import { marksKey, surfaceKey, usePlugins } from "../_lib/plugins.ts";
import { Mark } from "./Mark.tsx";

/** A page that asks for a row in the thread list, with the plugin it is from. */
export type NavPage = { plugin: string; page: PluginPageSpec; target: `plugin:${string}/${string}` };

/** The pages of plugins turned on that ask for a row, minus those hidden everywhere; under [space], minus those hidden there too. */
export function useNavPages(space?: string): NavPage[] {
  const installed = usePlugins((s) => s.installed);
  const hidden = useHiddenPluginPages();
  return useMemo(
    () =>
      (installed ?? [])
        .filter((p) => p.enabled)
        .flatMap((p) => (p.manifest.contributes?.pages ?? []).filter((page) => page.sidebar !== false).map((page) => ({ plugin: p.manifest.id, page, target: `plugin:${p.manifest.id}/${page.id}` as const })))
        .filter(({ plugin, page }) => (space === undefined ? !hidden.includes(pluginPageKey(plugin, page.id)) : pluginPageShownIn(hidden, plugin, page.id, space))),
    [installed, hidden, space],
  );
}

/** Every page that asks for a row, with whether it shows under [space], for the space's menu to switch. */
export function useSpacePageSwitches(space: string): { page: NavPage; shown: boolean }[] {
  const all = useNavPages();
  const hidden = useHiddenPluginPages();
  return useMemo(() => all.map((page) => ({ page, shown: pluginPageShownIn(hidden, page.plugin, page.page.id, space) })), [all, hidden, space]);
}

export function PluginNavRows(props: { space?: string; spaceDir?: string; onScreen?: boolean; onOpen?: (target: NavPage["target"]) => void }) {
  const view = useStore((s) => s.view);
  const counts = usePlugins((s) => s.counts);
  const marks = usePlugins((s) => s.marks);
  const pages = useNavPages(props.space);
  // A plugin counts for the space on screen, and with a space named for any space's row.
  const onScreen = props.onScreen ?? true;
  return (
    <>
      {pages.map(({ plugin, page, target }) => (
        <NavRow
          key={target}
          current={onScreen && view === target}
          icon={page.glyph ? <GlyphMark glyph={page.glyph} /> : page.icon ? <PluginIcon icon={page.icon} size={16} /> : undefined}
          // A space's own count when its plugin gave one, else the on-screen space's.
          count={(props.spaceDir ? counts[marksKey(surfaceKey(plugin, page.id), props.spaceDir)] : undefined) ?? (onScreen ? counts[surfaceKey(plugin, page.id)] : undefined)}
          trail={props.spaceDir ? marks[marksKey(surfaceKey(plugin, page.id), props.spaceDir)]?.map((m) => <span key={m.image} title={m.name}><Mark mark={m} plugin={plugin} /></span>) : undefined}
          data-action={`page-${plugin}-${page.id}`}
          onClick={() => (props.onOpen ? props.onOpen(target) : showView(target))}
        >
          {page.title}
        </NavRow>
      ))}
    </>
  );
}
