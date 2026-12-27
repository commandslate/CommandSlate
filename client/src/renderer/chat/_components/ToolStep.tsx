import {
  BellOff,
  Circle,
  CircleCheck,
  CircleSlash,
  CircleX,
  Clock,
  FilePen,
  FileText,
  Globe,
  LayoutGrid,
  ListChecks,
  MessageCircleQuestion,
  MessageSquareQuote,
  Search,
  Square,
  SquareCheck,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { useEffect, useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { fullChatMessage, readChatMessage } from "../../store.ts";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { DiffBlock, DiffCount } from "../../ui/DiffBlock.tsx";
import { useChatDiffLook } from "../_lib/chatDiffs.ts";
import { parseFileRef } from "../_lib/fileRef.ts";
import { stepCategory, stepKind, took, verbOf } from "../_lib/steps.ts";
import { formatTook } from "../_lib/took.ts";
import { StepRow } from "./StepRow.tsx";
import { SubAgentLogo } from "./SubAgentCard.tsx";
import styles from "./ToolStep.module.scss";

/** The icon a step's kind draws, then its category, then a few of the engine's verbs. */
function iconOf(step: ChatMessage): LucideIcon {
  switch (stepKind(step)) {
    case "shell":
      return SquareTerminal;
    case "edit":
      return FilePen;
    case "askOperator":
      return MessageCircleQuestion;
    case "board":
      return LayoutGrid;
    default:
  }
  if (step.text === "Searched the web" || step.text === "Fetched a web page") return Globe;
  if (step.text === "Updated the plan") return ListChecks;
  switch (stepCategory(step)) {
    case "read":
      return FileText;
    case "search":
      return Search;
    default:
      return Wrench;
  }
}

type Asked = NonNullable<ChatMessage["operatorAsked"]>[number];
type Answer = NonNullable<ChatMessage["operatorAnswers"]>[number];

/** One question and what the operator said to it; [asked] is how it was put, when the step's arguments said. */
type Answered = { question: string; asked?: Asked; answers: Answer[] };

/** The answers under the questions they answer, in the order asked; one the arguments did not name is a question of its own. */
function answeredQuestions(asked: readonly Asked[], answers: readonly Answer[]): Answered[] {
  const out: Answered[] = asked.map((a) => ({ question: a.question, asked: a, answers: [] }));
  for (const answer of answers) {
    let group = out.find((g) => g.question.trim() === answer.question.trim());
    if (!group) out.push((group = { question: answer.question, answers: [] }));
    group.answers.push(answer);
  }
  return out.filter((g) => g.answers.length > 0);
}

/** One option of an answered question: ticked when picked, faded when not, as a radio or a checkbox as the question was. */
function AnsweredOption(props: { label: string; description?: string; picked: boolean; multi: boolean }) {
  const Mark = props.multi ? (props.picked ? SquareCheck : Square) : props.picked ? CircleCheck : Circle;
  return (
    <li className={styles.option} data-picked={props.picked || undefined}>
      <Mark size={15} className={styles.mark} />
      <span className={styles.optionText}>
        <span className={styles.optionLabel}>{props.label}</span>
        {props.description && <span className={styles.optionDescription}>{props.description}</span>}
      </span>
    </li>
  );
}

/** One question as the operator saw it: its kind, its words, every option with the picks ticked, then anything they wrote. */
function AnsweredQuestion(props: { answered: Answered }) {
  const { question, asked, answers } = props.answered;
  const choices = answers.filter((a) => (a.kind ?? "choice") === "choice").map((a) => a.answer);
  const texts = answers.filter((a) => a.kind === "text");
  const unanswered = answers.find((a) => a.kind === "dismissed" || a.kind === "timeout" || a.kind === "off");
  const options = asked?.options ?? [];
  const multi = asked?.multi ?? choices.length > 1;
  // A pick the options did not list (an older engine's, or one cut short) still shows, ticked.
  const offList = choices.filter((c) => !options.some((o) => o.label === c));
  const kind = options.length === 0 ? l10n.answeredOpen : multi ? l10n.answeredMulti : l10n.answeredSingle;
  return (
    <section className={styles.question}>
      <header className={styles.questionHead}>
        <MessageCircleQuestion size={13} />
        <span>{kind}</span>
        {asked?.tag && <span className={styles.tag}>{asked.tag}</span>}
        {multi && options.length > 0 && !unanswered && <span className={styles.picked}>{l10n.answeredPicked(choices.length, options.length)}</span>}
      </header>
      <p className={styles.questionWords}>{question}</p>
      {(options.length > 0 || offList.length > 0) && (
        <ul className={styles.options}>
          {options.map((o) => (
            <AnsweredOption key={o.label} label={o.label} description={o.description} picked={choices.includes(o.label)} multi={multi} />
          ))}
          {offList.map((c) => (
            <AnsweredOption key={`picked:${c}`} label={c} picked multi={multi} />
          ))}
        </ul>
      )}
      {texts.map((t, i) => (
        <blockquote key={i} className={styles.theirWords}>
          <span className={styles.theirWordsHead}>
            <MessageSquareQuote size={13} />
            {l10n.answeredInTheirWords}
          </span>
          <span className={styles.theirWordsText}>{t.answer}</span>
        </blockquote>
      ))}
      {unanswered && <Unanswered answer={unanswered} />}
    </section>
  );
}

/** Why a question has no pick: closed, timed out, or never shown. */
function Unanswered(props: { answer: Answer }) {
  const { kind, timeoutSeconds } = props.answer;
  const [Icon, words] =
    kind === "timeout"
      ? [Clock, l10n.answeredTimedOut(timeoutSeconds ? formatTook(timeoutSeconds * 1000) : undefined)]
      : kind === "off"
        ? [BellOff, l10n.answeredQuestionsOff]
        : [CircleSlash, l10n.answeredNoChoice];
  return (
    <p className={styles.noChoice} title={props.answer.answer}>
      <Icon size={13} />
      {words}
    </p>
  );
}

/** The row's icon and verb: answered when anything was picked or written, else why not. */
function outcome(answers: readonly Answer[]): { Icon: LucideIcon; verb: string; answered: boolean } {
  if (answers.some((a) => (a.kind ?? "choice") === "choice" || a.kind === "text")) return { Icon: CircleCheck, verb: l10n.toolAnswered, answered: true };
  if (answers.some((a) => a.kind === "timeout")) return { Icon: Clock, verb: l10n.questionTimedOut, answered: false };
  if (answers.some((a) => a.kind === "off")) return { Icon: BellOff, verb: l10n.questionNotAsked, answered: false };
  return { Icon: CircleSlash, verb: l10n.questionClosed, answered: false };
}

/** A question put to the operator in the chat: each question as it was put, its picks among its options, their own words, or why there are none. */
function AnsweredStep(props: { message: ChatMessage; answers: NonNullable<ChatMessage["operatorAnswers"]> }) {
  const time = took(props.message);
  const answered = answeredQuestions(props.message.operatorAsked ?? [], props.answers);
  const { Icon, verb, answered: picked } = outcome(props.answers);
  return (
    <StepRow
      icon={<Icon size={15} className={picked ? styles.passed : undefined} />}
      verb={verb}
      trailing={time !== undefined && <span className={styles.took}>{formatTook(time)}</span>}
      extras={
        <div className={styles.answered} data-part="operator-answers">
          {answered.map((a, i) => (
            <AnsweredQuestion key={i} answered={a} />
          ))}
        </div>
      }
    />
  );
}

/** An opened step's diff or output. An edit's detail is the file it changed, which a quote of its lines names. */
function StepBody(props: { diff?: string; result?: string; path?: string }) {
  const look = useChatDiffLook();
  return props.diff ? <DiffBlock diff={props.diff} path={props.path} look={look} /> : props.result ? <pre className={styles.output}>{props.result}</pre> : null;
}

/** The file an edit step changed, where its detail reads as one path. */
const editedPath = (step: ChatMessage): string | undefined => (stepKind(step) === "edit" && step.detail ? parseFileRef(step.detail)?.path : undefined);

/**
 * An opened slim step's body: the chat leaves its diff and output out until
 * it is opened, so they are read then (a read of the engine's own projection).
 */
function SlimStepBody(props: { message: ChatMessage }) {
  const [full, setFull] = useState(() => fullChatMessage(props.message));
  useEffect(() => {
    const kept = fullChatMessage(props.message);
    if (kept) return setFull(kept);
    let live = true;
    readChatMessage(props.message).then(
      (m) => live && setFull(m),
      () => live && setFull(props.message),
    );
    return () => {
      live = false;
    };
  }, [props.message]);
  return full ? <StepBody diff={full.diff} result={full.result} path={editedPath(props.message)} /> : null;
}

/**
 * One thing the agent did with a tool: the verb, what it acted on, how long
 * it took, and on a click the edit's diff or the tool's output.
 */
export function ToolStep(props: { message: ChatMessage }) {
  const { detail, diff, diffStat, result, hasResult, slim, resultIsError, operatorAnswers } = props.message;
  if (operatorAnswers?.length) return <AnsweredStep message={props.message} answers={operatorAnswers} />;
  const Icon = iconOf(props.message);
  const time = took(props.message);
  const opens = slim ? Boolean(diffStat || hasResult) : Boolean(diff || result);
  return (
    <StepRow
      icon={stepKind(props.message) === "subAgent" ? <SubAgentLogo step={props.message} size={15} /> : <Icon size={15} />}
      verb={verbOf(props.message)}
      detail={detail}
      failed={resultIsError}
      trailing={
        <>
          {resultIsError ? (
            <CircleX size={14} className={styles.failed} />
          ) : diff ? (
            <DiffCount diff={diff} />
          ) : diffStat ? (
            <ChangeCount added={diffStat.added} removed={diffStat.removed} />
          ) : null}
          {time !== undefined && <span className={styles.took}>{formatTook(time)}</span>}
        </>
      }
    >
      {opens && (slim ? <SlimStepBody message={props.message} /> : <StepBody diff={diff} result={result} path={editedPath(props.message)} />)}
    </StepRow>
  );
}
