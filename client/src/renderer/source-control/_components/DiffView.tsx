import { useEffect, useMemo, useState } from "react";

import { l10n } from "../../l10n.ts";
import { gitRead } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { diffArgs, type Change } from "../gitStatus.ts";
import styles from "./DiffView.module.scss";

const LINES_SHOWN = 1500;

/** One change's diff, from its first hunk on, capped to avoid hanging on large diffs. */
export function DiffView(props: { dir: string; change: Change }) {
  const { dir, change } = props;
  const [text, setText] = useState<string | null>(null);
  const [limit, setLimit] = useState(LINES_SHOWN);
  useEffect(() => {
    let live = true;
    setLimit(LINES_SHOWN);
    gitRead(dir, diffArgs(change)).then(
      (out) => live && setText(out.stdout || out.stderr),
      (e: Error) => live && setText(e.message),
    );
    return () => {
      live = false;
    };
  }, [dir, change.path, change.staged, change.untracked]);
  const shown = useMemo(() => {
    if (text === null) return null;
    const lines = text.split("\n");
    const from = lines.findIndex((l) => l.startsWith("@@"));
    return from < 0 ? lines : lines.slice(from);
  }, [text]);
  if (shown === null) return null;
  const visible = shown.length > limit ? shown.slice(0, limit) : shown;
  return (
    <div className={styles.diff}>
      {visible.map((line, i) => (
        <span
          key={i}
          className={cx(styles.line, line.startsWith("@@") ? styles.hunk : line.startsWith("+") ? styles.added : line.startsWith("-") && styles.removed)}
        >
          {line || " "}
        </span>
      ))}
      {shown.length > limit && (
        <div className={styles.line}>
          <Button onClick={() => setLimit((n) => n + LINES_SHOWN)}>{l10n.showMore}</Button>
        </div>
      )}
    </div>
  );
}
