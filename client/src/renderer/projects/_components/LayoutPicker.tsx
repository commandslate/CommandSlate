import { Folder, Layers } from "lucide-react";

import { l10n } from "../../l10n.ts";
import type { RepoLayout } from "../../store.ts";
import styles from "./LayoutPicker.module.scss";

const LAYOUTS: RepoLayout[] = ["monorepo", "repos"];

function LayoutIcon(props: { layout: RepoLayout }) {
  return props.layout === "monorepo" ? <Folder size={12} /> : <Layers size={12} />;
}

/**
 * New project's pill toggle, in its composer's bar: whether its coordinator
 * makes everything in one folder (a monorepo) or a repo for each part.
 * Multiple repos is the default.
 */
export function LayoutPicker(props: { layout: RepoLayout; onChange: (layout: RepoLayout) => void }) {
  const t = l10n.spaceSetup;
  return (
    <div className={styles.track} role="radiogroup" aria-label={t.layoutPick}>
      {LAYOUTS.map((layout) => (
        <button
          key={layout}
          className={styles.segment}
          role="radio"
          aria-checked={layout === props.layout}
          title={t.layoutWhy[layout]}
          data-action="repo-layout"
          data-layout={layout}
          onClick={() => props.onChange(layout)}
        >
          <LayoutIcon layout={layout} />
          {t.layout[layout]}
        </button>
      ))}
    </div>
  );
}
