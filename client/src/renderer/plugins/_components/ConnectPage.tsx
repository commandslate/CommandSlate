// Before anything is connected: what it is for, and each provider with its
// Connect (`connect` {provider}), or Cancel (`cancelConnect`) while its
// sign-in waits on the browser. With [actionName] the same cards offer
// another step (turning a signed-in account on for a space), and [more]
// gives quieter ways on beneath them. Over it all, the providers' own marks.
import { createComponentImplementation } from "@a2ui/react";
import type { CSSProperties } from "react";

import { Button } from "../../ui/Button.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { ConnectPageApi } from "../_lib/pageApis.ts";
import { usePage } from "../_lib/pageContext.ts";
import styles from "./ConnectPage.module.scss";
import { Mark, type MarkSpec } from "./Mark.tsx";

/** One mark per kind of provider, in order, at most four. */
function heroMarks(providers: { mark?: unknown }[]): MarkSpec[] {
  const seen = new Set<string>();
  const marks: MarkSpec[] = [];
  for (const p of providers) {
    const mark = p.mark as MarkSpec | undefined;
    if (!mark?.image || seen.has(mark.image)) continue;
    seen.add(mark.image);
    marks.push(mark);
  }
  return marks.slice(0, 4);
}

export const PluginConnectPage = createComponentImplementation(ConnectPageApi, ({ props }) => {
  const { emit } = usePage();
  const marks = heroMarks(props.providers);
  return (
    <div className={styles.page}>
      <div className={styles.column}>
        {marks.length > 0 && (
          <div className={styles.hero} aria-hidden>
            {marks.map((mark, n) => (
              <span key={mark.image} className={styles.heroTile} style={{ "--n": n, "--count": marks.length } as CSSProperties}>
                <Mark mark={mark} />
              </span>
            ))}
          </div>
        )}
        <h2 className={styles.headline}>{props.headline}</h2>
        <p className={styles.lead}>{props.lead}</p>
        <ul className={styles.providers}>
          {props.providers.map((provider) => (
            <li key={provider.id} className={styles.provider} data-provider={provider.id} data-waiting={provider.waiting || undefined}>
              <Mark mark={provider.mark as MarkSpec | undefined} large />
              <div className={styles.words}>
                <div className={styles.name}>{provider.title}</div>
                <div className={styles.about}>{provider.about}</div>
              </div>
              {provider.waiting ? (
                <Button data-action="cancel-connect" onClick={() => emit("cancelConnect")}>
                  {props.cancelLabel}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  data-action={props.actionName ?? "connect"}
                  disabled={props.busy}
                  onClick={() => emit(props.actionName ?? "connect", provider.context ?? { provider: provider.id })}
                >
                  {props.connectLabel}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {props.more && props.more.length > 0 && (
          <div className={styles.more}>
            {props.more.map((m) => (
              <Button key={m.name} variant="quiet" data-action={m.name} onClick={() => emit(m.name, m.context)}>
                {m.label}
              </Button>
            ))}
          </div>
        )}
        {props.note && <p className={styles.note}>{props.note}</p>}
        {props.error && <Refusal>{props.error}</Refusal>}
      </div>
    </div>
  );
});
