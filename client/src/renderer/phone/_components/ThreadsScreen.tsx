import type { PhoneThread } from "../../../shared/phone.ts";
import { phoneWords as t } from "../../l10n.ts";
import { ago } from "../_lib/ago.ts";
import styles from "./ThreadsScreen.module.scss";

function stateOf(thread: PhoneThread): string | null {
  if (thread.waiting === "question") return t.asksQuestion;
  if (thread.waiting === "approval") return t.asksApproval;
  if (thread.waiting === "you") return thread.note || t.needsYou;
  return thread.working ? t.working : null;
}

function Rows(props: { title?: string; threads: PhoneThread[]; onOpen: (id: string) => void }) {
  if (props.threads.length === 0) return null;
  const now = Date.now();
  return (
    <section className={styles.part}>
      {props.title && <h2>{props.title}</h2>}
      <ul>
        {props.threads.map((thread) => {
          const state = stateOf(thread);
          return (
            <li key={thread.id}>
              <button className={styles.row} data-thread={thread.id} data-waiting={thread.waiting} data-working={thread.working || undefined} onClick={() => props.onOpen(thread.id)}>
                <span className={styles.title}>{thread.title || t.untitled}</span>
                <span className={styles.when}>{ago(thread.at, now)}</span>
                {(state || thread.space) && (
                  <span className={styles.about}>
                    {state && <span className={styles.state}>{state}</span>}
                    {thread.space && <span>{thread.space}</span>}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Every open thread, those waiting on the operator first. */
export function ThreadsScreen(props: { threads: PhoneThread[] | null; onOpen: (id: string) => void }) {
  const { threads } = props;
  const waiting = threads?.filter((thread) => thread.waiting) ?? [];
  const rest = threads?.filter((thread) => !thread.waiting) ?? [];
  return (
    <main className={styles.screen}>
      <h1>{t.threads}</h1>
      {threads?.length === 0 && <p className={styles.empty}>{t.noThreads}</p>}
      {!threads && <p className={styles.empty}>{t.loading}</p>}
      <Rows title={t.waitingOnYou} threads={waiting} onOpen={props.onOpen} />
      <Rows title={waiting.length > 0 ? t.everythingElse : undefined} threads={rest} onOpen={props.onOpen} />
    </main>
  );
}
