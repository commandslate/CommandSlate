import { CornerUpLeft, LoaderCircle } from "lucide-react";
import { useMemo } from "react";

import { FileChips } from "../../chat/_components/FileChips.tsx";
import { Markdown } from "../../chat/_components/Markdown.tsx";
import { ReferredThreads } from "../../chat/_components/UserMessage.tsx";
import { parseTurn } from "../../chat/_lib/attachments.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { hasAnswer, type Exchange } from "../_lib/sideChats.ts";
import styles from "./SideExchange.module.scss";

/**
 * One question asked on the side and its answer, as it is written and once
 * it is filed. An answer with words can be copied or brought into the
 * thread by itself; one cut short still can.
 */
export function SideExchange(props: { exchange: Exchange; onBring?: () => void; onStop?: () => void }) {
  const { exchange } = props;
  const running = exchange.state === "running";
  // Its files are written on the question as a turn's are, and read back out the same way.
  const asked = useMemo(() => parseTurn(exchange.question), [exchange.question]);
  return (
    <article className={styles.exchange} data-side-exchange={exchange.id} data-state={exchange.state}>
      {asked.text && <p className={styles.question}>{asked.text}</p>}
      <FileChips files={asked.files} align="right" />
      {exchange.threadRefs && exchange.threadRefs.length > 0 && <ReferredThreads refs={exchange.threadRefs} />}
      {exchange.answer && (
        <div className={styles.answer}>
          <Markdown text={exchange.answer} />
        </div>
      )}
      {running && (
        <div className={styles.running}>
          <LoaderCircle size={13} className={styles.spin} />
          <span>{l10n.side.answering}</span>
          {props.onStop && (
            <Button variant="quiet" data-action="stop-side-answer" onClick={props.onStop}>
              {l10n.side.stop}
            </Button>
          )}
        </div>
      )}
      {exchange.state === "stopped" && <p className={styles.quiet}>{l10n.side.stopped}</p>}
      {exchange.state === "failed" && <Refusal>{exchange.error || l10n.side.failed}</Refusal>}
      {hasAnswer(exchange) && (
        <div className={styles.actions}>
          <CopyButton text={exchange.answer} />
          {props.onBring && (
            <IconButton title={l10n.side.bringThis} aria-label={l10n.side.bringThis} data-action="bring-side-exchange" onClick={props.onBring}>
              <CornerUpLeft size={13} />
            </IconButton>
          )}
        </div>
      )}
    </article>
  );
}
