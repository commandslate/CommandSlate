import { Check, CircleAlert, CircleCheck, LoaderCircle, SquareSlash, TriangleAlert } from "lucide-react";
import { Fragment, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Field } from "../../ui/Field.tsx";
import type { CommandCard as Card } from "../_lib/cards.ts";
import { Markdown } from "./Markdown.tsx";
import styles from "./CommandCard.module.scss";

const ICONS = { info: SquareSlash, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };

/** Text with `code` in backticks drawn as code. */
function Inline(props: { children: string }) {
  return (
    <>
      {props.children.split("`").map((part, index) => (
        <Fragment key={index}>{index % 2 === 1 ? <code className={styles.code}>{part}</code> : part}</Fragment>
      ))}
    </>
  );
}

/** What a slash command the window carried out came to: facts, choices and what to do next. */
export function CommandCard(props: { card: Card }) {
  const { card } = props;
  const [all, setAll] = useState(false);
  const Icon = ICONS[card.tone];
  const rows = card.rows ?? [];
  const folds = card.collapseAfter !== undefined && rows.length > card.collapseAfter;
  const shown = folds && !all ? rows.slice(0, card.collapseAfter) : rows;
  return (
    <div className={styles.card} data-command-card={card.tone} data-busy={card.busy === true}>
      <div className={styles.head}>
        {card.busy ? <LoaderCircle size={15} className={styles.busy} /> : <Icon size={15} className={styles.icon} />}
        <span className={styles.title}>{card.title}</span>
        <span className={styles.command}>{card.command}</span>
      </div>
      {shown.length > 0 && (
        <div className={styles.rows}>
          {shown.map((row, index) => (
            <div key={index} className={styles.row} data-card-row={row.value} data-opens={row.open !== undefined} onClick={row.open}>
              {row.status && <span className={styles.dot} data-status={row.status} />}
              {row.label && <span className={styles.label}>{row.label}</span>}
              <span className={row.mono ? styles.mono : styles.value}>{row.value}</span>
              <span className={styles.detail}>{row.detail}</span>
              {row.trailing && <span className={styles.trailing}>{row.trailing}</span>}
            </div>
          ))}
        </div>
      )}
      {folds && (
        <button className={styles.more} data-action="card-rows" onClick={() => setAll(!all)}>
          {all ? l10n.slashCardShowFewer : l10n.slashCardShowAll(rows.length)}
        </button>
      )}
      {card.options && (
        <div className={styles.options} role="radiogroup">
          {card.options.map((option) => (
            <button key={option.id} className={styles.option} role="radio" aria-checked={option.selected} data-card-option={option.id} onClick={() => card.onPick?.(option.id)}>
              <span className={styles.tick}>{option.selected && <Check size={13} />}</span>
              <span className={styles.value}>{option.label}</span>
              <span className={styles.detail}>{option.detail}</span>
            </button>
          ))}
        </div>
      )}
      {card.body && (
        <div className={styles.body} data-card-body>
          <Markdown text={card.body} />
        </div>
      )}
      {card.note && (
        <p className={styles.note}>
          <Inline>{card.note}</Inline>
        </p>
      )}
      {card.actions && card.actions.length > 0 && (
        <div className={styles.actions}>
          {card.actions.map((action) => (
            <Button key={action.id} data-card-action={action.id} onClick={action.run}>
              {action.label}
            </Button>
          ))}
        </div>
      )}
      {card.reply && <Reply {...card.reply} />}
    </div>
  );
}

/** The card's own field: Enter sends what is typed and empties it. */
function Reply(props: { placeholder: string; send: (text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <Field
      data-card-reply
      value={text}
      placeholder={props.placeholder}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || text.trim() === "") return;
        props.send(text.trim());
        setText("");
      }}
    />
  );
}
