import type { ReactNode } from "react";

import styles from "./Notice.module.scss";

/** A whole screen with one thing to say. */
export function Notice(props: { title: string; words: string; mark: string; children?: ReactNode }) {
  return (
    <main className={styles.notice} data-notice={props.mark}>
      <h1>{props.title}</h1>
      {props.children}
      <p>{props.words}</p>
    </main>
  );
}
