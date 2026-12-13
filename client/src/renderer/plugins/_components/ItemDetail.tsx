// A work item's pane beside its list: what the list carries at once, then
// what the plugin reads of it (request `detail` {item, olderThan?}), with the
// status as a menu of where it can move (`moveTargets`, `move`) and a
// comment box (`comment`) where it takes writes. Its buttons send
// `startThread`, `openThread` and `close`. Every word is the plugin's.
import { createComponentImplementation } from "@a2ui/react";
import { ChevronDown, ExternalLink, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Markdown } from "../../chat/_components/Markdown.tsx";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { MarkdownEditor } from "../../ui/MarkdownEditor.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { ItemDetailApi } from "../_lib/pageApis.ts";
import { usePage, wordsOf } from "../_lib/pageContext.ts";
import { PluginRefused } from "../_lib/runtime.ts";
import styles from "./ItemDetail.module.scss";
import { openWeb } from "./ItemRow.tsx";
import { PriorityMark } from "./PriorityMark.tsx";

type Status = { id: string; name: string; color?: string | null };
type Comment = { author?: string; body: string; at: string };
type Detail = { description?: string | null; assignee?: string | null; comments: Comment[]; olderComments?: string | null };
type Words = ReturnType<typeof wordsOf>;

function Property(props: { label: string; children: ReactNode }) {
  return (
    <div className={styles.property}>
      <span className={styles.propertyLabel}>{props.label}</span>
      <span className={styles.propertyValue}>{props.children}</span>
    </div>
  );
}

function CommentCard(props: { comment: Comment; w: Words }) {
  const { comment } = props;
  return (
    <div className={styles.comment}>
      <div className={styles.commentHead}>
        <span className={styles.author}>{comment.author || props.w("someone")}</span>
        <span>{new Date(comment.at).toLocaleDateString([], { dateStyle: "medium" })}</span>
      </div>
      <Markdown text={comment.body} />
    </div>
  );
}

const dot = (color: string | null | undefined) => <i className={styles.dot} style={{ background: color ?? undefined }} />;

function StatusMenu(props: { item: unknown; status: Status | null; disabled: boolean; w: Words; onMove: (to: Status) => void }) {
  const { request } = usePage();
  const { w } = props;
  const [targets, setTargets] = useState<Status[] | "reading" | "failed">("reading");
  const read = () => {
    setTargets("reading");
    request("moveTargets", { item: props.item }).then(
      (states) => setTargets(Array.isArray(states) ? (states as Status[]) : []),
      () => setTargets("failed"),
    );
  };
  const name = props.status?.name ?? w("noStatus");
  const current = props.status?.id;
  return (
    <Menu
      trigger={(open, toggle) => (
        <button
          className={styles.status}
          aria-expanded={open}
          disabled={props.disabled}
          title={w("changeStatus", { name })}
          data-action="change-status"
          onClick={() => {
            if (!open) read();
            toggle();
          }}
        >
          {dot(props.status?.color)}
          {name}
          <ChevronDown size={12} />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className={styles.menuHead}>{w("moveTo")}</div>
          {targets === "reading" && <div className={styles.menuNote}>{w("readingStatuses")}</div>}
          {targets === "failed" && <div className={styles.menuNote}>{w("moveTargetsFailed")}</div>}
          {Array.isArray(targets) && (
            <>
              {/* A tracker may list only where it can go: the status it is in is added for the tick. */}
              {props.status && !targets.some((t) => t.id === current) && (
                <MenuItem checked disabled onClick={() => undefined} icon={dot(props.status.color)}>
                  {props.status.name}
                </MenuItem>
              )}
              {targets.map((t) => (
                <MenuItem
                  key={t.id}
                  checked={t.id === current}
                  disabled={t.id === current}
                  data-action="move-to"
                  icon={dot(t.color)}
                  onClick={() => {
                    close();
                    props.onMove(t);
                  }}
                >
                  {t.name}
                </MenuItem>
              ))}
              {!targets.some((t) => t.id !== current) && <div className={styles.menuNote}>{w("noMoves")}</div>}
            </>
          )}
        </>
      )}
    </Menu>
  );
}

function Composer(props: { item: unknown; block: string | null; w: Words; onPosted: (body: string) => void }) {
  const { request } = usePage();
  const { w } = props;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mac = useStore((s) => s.machine?.platform === "darwin");
  const shortcut = mac ? "⌘↩" : "Ctrl+Enter";
  if (props.block) return <Note>{props.block}</Note>;
  const canSend = !sending && text.trim() !== "";
  const send = () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    const body = text;
    request("comment", { item: props.item, body }).then(
      () => {
        setSending(false);
        setText("");
        props.onPosted(body);
      },
      (e: unknown) => {
        setSending(false);
        const code = e instanceof PluginRefused ? e.code : undefined;
        setError(code === "reconnect" ? w("commentReconnect") : code === "uncertain" ? w("commentUncertain") : w("commentFailed"));
      },
    );
  };
  return (
    <div
      className={styles.composer}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          send();
        }
      }}
    >
      <MarkdownEditor rows={4} value={text} placeholder={w("commentPlaceholder")} disabled={sending} data-action="issue-comment" onChange={setText} />
      {error && <Refusal>{error}</Refusal>}
      <div className={styles.composerActions}>
        <Button variant="primary" disabled={!canSend} title={w("commentPostTooltip", { shortcut })} data-action="post-comment" onClick={send}>
          {w("commentPost")}
        </Button>
      </div>
    </div>
  );
}

function Pane(props: {
  item: Record<string, unknown>;
  itemKey: string;
  title: string;
  url?: string;
  status: Status | null;
  team?: string | null;
  priority?: number;
  priorityName?: string;
  tags: { name: string; color?: string | null }[];
  description?: string | null;
  thread?: string | null;
  writable: boolean;
  block: string | null;
  strings: Record<string, string>;
}) {
  const { emit, request } = usePage();
  const w = wordsOf(props.strings);
  const [moved, setMoved] = useState<Status | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [posted, setPosted] = useState<Comment[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [failed, setFailed] = useState(false);
  const [older, setOlder] = useState<"idle" | "reading" | "failed">("idle");
  // A move shows at once, till the plugin has answered.
  const status = moved ?? props.status;

  const move = (to: Status) => {
    const before = props.status;
    setMoved(to);
    setMoving(true);
    setMoveError(null);
    request("move", { item: props.item, state: to }).then(
      () => {
        // The row holds the move now, and whatever comes after it.
        setMoved(null);
        setMoving(false);
      },
      (e: unknown) => {
        setMoved(null);
        setMoving(false);
        const why = w("moveFailed", { to: to.name, from: before?.name ?? "-" });
        setMoveError(e instanceof PluginRefused && e.code === "reconnect" ? `${why} ${w("commentReconnect")}.` : why);
      },
    );
  };

  useEffect(() => {
    let current = true;
    request("detail", { item: props.item }).then(
      (read) => current && setDetail(read as Detail),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
    // The pane is keyed by its item, so this reads once.
  }, []);

  const showOlder = () => {
    if (!detail?.olderComments) return;
    setOlder("reading");
    request("detail", { item: props.item, olderThan: detail.olderComments }).then(
      (read) => {
        const page = read as Detail;
        setDetail({ ...detail, comments: [...page.comments, ...detail.comments], olderComments: page.olderComments });
        setOlder("idle");
      },
      () => setOlder("failed"),
    );
  };

  const description = detail?.description ?? props.description ?? "";
  return (
    <aside className={styles.pane} data-pane="issue">
      <div className={styles.bar}>
        <span className={styles.key}>{props.itemKey}</span>
        <IconButton title={w("closePane")} data-action="close-issue" onClick={() => emit("close", { item: props.item })}>
          <X size={15} />
        </IconButton>
      </div>
      <div className={styles.scroll}>
        <h2 className={styles.title}>{props.title}</h2>
        <div className={styles.actions}>
          {props.thread ? (
            <Button variant="primary" data-action="open-issue-thread" title={w("inThread", { title: props.thread })} onClick={() => emit("openThread", { item: props.item })}>
              {w("openThread")}
            </Button>
          ) : (
            <Button variant="primary" data-action="start-issue-thread" onClick={() => emit("startThread", { item: props.item })}>
              {w("startThread")}
            </Button>
          )}
          {props.url && (
            <Button variant="quiet" onClick={() => openWeb(props.url)}>
              <ExternalLink size={13} />
              {w("openIn")}
            </Button>
          )}
        </div>

        <div className={styles.properties}>
          <Property label={w("status")}>
            {props.writable ? (
              <StatusMenu item={props.item} status={status} disabled={moving || props.block !== null} w={w} onMove={move} />
            ) : (
              <>
                {dot(status?.color)}
                {status?.name ?? w("noStatus")}
              </>
            )}
          </Property>
          {moveError && <Refusal>{moveError}</Refusal>}
          {props.team && <Property label={w("team")}>{props.team}</Property>}
          <Property label={w("assignee")}>{detail ? (detail.assignee ?? w("unassigned")) : "-"}</Property>
          <Property label={w("priority")}>
            <PriorityMark priority={props.priority} name={props.priorityName} />
            {props.priorityName}
          </Property>
          {props.tags.length > 0 && (
            <Property label={w("labels")}>
              <span className={styles.labels}>
                {props.tags.map((tag) => (
                  <span key={tag.name} className={styles.label}>
                    {dot(tag.color)}
                    {tag.name}
                  </span>
                ))}
              </span>
            </Property>
          )}
        </div>

        {failed && <Note>{w("loadFailed")}</Note>}
        <div className={styles.description}>{description.trim() ? <Markdown text={description} /> : <Note>{w("noDescription")}</Note>}</div>

        {detail && (
          <section className={styles.comments}>
            <h3 className={styles.heading}>{w("comments")}</h3>
            {detail.olderComments && (
              <Button variant="quiet" data-action="older-comments" disabled={older === "reading"} onClick={showOlder}>
                {w("showOlder")}
              </Button>
            )}
            {older === "failed" && <Note>{w("olderFailed")}</Note>}
            {detail.comments.length + posted.length === 0 && <Note>{w("noComments")}</Note>}
            {[...detail.comments, ...posted].map((comment, at) => (
              <CommentCard key={`${comment.at}:${at}`} comment={comment} w={w} />
            ))}
          </section>
        )}
        {props.writable && <Composer item={props.item} block={props.block} w={w} onPosted={(body) => setPosted((all) => [...all, { author: "", body, at: new Date().toISOString() }])} />}
      </div>
    </aside>
  );
}

export const PluginItemDetail = createComponentImplementation(ItemDetailApi, ({ props }) => (
  // A new item is a new pane, read afresh.
  <Pane
    key={props.itemKey}
    item={props.item}
    itemKey={props.itemKey}
    title={props.title}
    url={props.url}
    status={props.status ?? null}
    team={props.team}
    priority={props.priority}
    priorityName={props.priorityName}
    tags={props.tags ?? []}
    description={props.description}
    thread={props.thread}
    writable={props.writable ?? false}
    block={props.block ?? null}
    strings={props.strings}
  />
));
