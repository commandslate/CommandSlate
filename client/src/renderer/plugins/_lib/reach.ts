// What an installed plugin's manifest lets it reach, in words, and whether a
// new manifest reaches further than an old one: Settings > Plugins lists the
// first, and an agent's install asks the operator again on the second.
import type { PluginManifest } from "../../../shared/plugins.ts";
import { l10n } from "../../l10n.ts";

const w = l10n.plugins.installed;

/** What [manifest] lets the plugin reach, a line each. */
export function reach(manifest: PluginManifest): string[] {
  const p = manifest.permissions ?? {};
  return [
    p.hosts?.length ? w.hosts(p.hosts.join(", ")) : null,
    p.oauth ? w.oauth : null,
    p.secrets ? w.secrets : null,
    p.threads ? (p.threads === "write" ? w.threadsWrite : w.threadsRead) : null,
    p.git ? w.git : null,
    p.data ? w.dataPermission : null,
    p.themes ? w.themesPermission : null,
    p.files ? w.filesPermission : null,
  ].filter((x): x is string => x !== null);
}

const THREADS = { read: 1, write: 2 } as const;

/** Whether [next] asks for anything [was] did not: a permission, a host, an agent tool, a hook or a contribution that reaches agents. */
export function reachesFurther(was: PluginManifest, next: PluginManifest): boolean {
  const a = was.permissions ?? {};
  const b = next.permissions ?? {};
  if ((b.hosts ?? []).some((h) => !(a.hosts ?? []).includes(h))) return true;
  if ((b.threads ? THREADS[b.threads] : 0) > (a.threads ? THREADS[a.threads] : 0)) return true;
  for (const flag of ["secrets", "oauth", "git", "themes", "files", "data"] as const) if (b[flag] && !a[flag]) return true;
  const ca = was.contributes ?? {};
  const cb = next.contributes ?? {};
  const names = (list: { name: string }[] | undefined) => new Set((list ?? []).map((t) => t.name));
  const tools = names(ca.agentTools);
  if ((cb.agentTools ?? []).some((t) => !tools.has(t.name))) return true;
  if ((cb.hooks ?? []).some((h) => !(ca.hooks ?? []).includes(h))) return true;
  for (const flag of ["threadBadges", "cards", "agentContext"] as const) if (cb[flag] && !ca[flag]) return true;
  return false;
}
