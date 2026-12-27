import type { CSSProperties } from "react";
import { Puzzle } from "lucide-react";

import { repoHue } from "../../sidebar/threadGroups.ts";
import type { Workspace } from "../../store.ts";
import { WorkingLight } from "./WorkingLight.tsx";
import styles from "./WorkspaceTile.module.scss";

/**
 * A workspace's square: its own icon when it has one, else its first letter
 * on its own colour. The Mod Space with no icon of its own shows a puzzle piece on an accent tile,
 * drawn here rather than kept as a file, so its look is the app's to change.
 * With [working] the working light sits on its corner.
 */
export function WorkspaceTile(props: { workspace: Workspace; size: number; working?: boolean }) {
  const { workspace } = props;
  const box = { "--tile": `${props.size}px` } as CSSProperties;
  const light = props.working && <WorkingLight />;
  if (workspace.icon) {
    return (
      <span className={styles.tile} style={box} data-icon="">
        <img src={workspace.icon} alt="" draggable={false} />
        {light}
      </span>
    );
  }
  if (workspace.modSpace) {
    return (
      <span className={styles.tile} style={box} data-mod-space="">
        <Puzzle size={Math.round(props.size * 0.58)} strokeWidth={props.size < 16 ? 2.6 : 2.2} aria-hidden />
        {light}
      </span>
    );
  }
  return (
    <span className={styles.tile} style={{ ...box, background: repoHue(workspace.name) }}>
      {workspace.label.trim().charAt(0).toUpperCase()}
      {light}
    </span>
  );
}
