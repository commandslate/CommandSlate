import { AlertTriangle, Download, ExternalLink, File, FileCode, FileImage, FileText, Image, Info, Maximize2, Minimize2, Table, Unlink, Expand, Workflow } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import type { ShownRead } from "../../../shared/bridge.ts";
import { fileMode, type FileMode } from "../../../shared/fileMode.ts";
import { shownPageHeight } from "../../../shared/shownPage.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { fileTarget, usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";
import { useDecoded } from "../_lib/decoded.ts";
import { svgDataUrl, useMermaid, type MermaidResult } from "../_lib/mermaid.ts";
import styles from "./ShownFileCard.module.scss";
import { Markdown } from "./Markdown.tsx";

type ShownFile = NonNullable<ChatMessage["shown"]>;

const t = () => l10n.shownFile;

/** A read per path, so a card scrolled back into view draws at once. */
const reads = new Map<string, Promise<ShownRead>>();
const readOf = (path: string, environmentId?: string) => {
  const key = `${environmentId ?? ""}\n${path}`;
  let read = reads.get(key);
  if (!read) {
    read = window.commandslate.readShown(path, environmentId);
    reads.set(key, read);
    // A file on another computer that could not be fetched (it was away) is asked for again next time.
    if (environmentId) void read.then((r) => r.kind === "missing" && reads.delete(key));
  }
  return read;
};

/** A page runs its script, never with `allow-same-origin`: that would hand it the app's origin. */
const PAGE_SANDBOX = "allow-scripts";

const ICONS: Partial<Record<FileMode, typeof File>> = { pdf: FileText, html: FileCode, image: Image, svg: Image, csv: Table, mermaid: Workflow, external: Table };

/** What draws with no card around it, the chat column's full width. */
const VISUAL: ReadonlySet<FileMode> = new Set<FileMode>(["html", "image", "svg", "mermaid"]);

/**
 * A file the agent showed in the chat (`show_in_chat`), drawn under its
 * step, with Open full view, Open in default app and Save a copy. A page, a
 * picture or a diagram fills the column with nothing around it, its actions
 * over its corner on hover; its step's row names it. Any other file is a card
 * with its title. A page draws in a sandboxed frame from the chat's
 * own folder (`main/localFiles.ts`) that runs its script, so a React mock-up
 * or an A2UI preview draws, but with an opaque origin: no reach into the app.
 * It is live in place, as tall as the page says it is. A Mermaid file
 * (`.mmd`) draws as its diagram (`_lib/mermaid.ts`), with Save as SVG
 * beside Save a copy; one that does not parse shows its source and why.
 * A right click on the card's head, or the picture, offers the same, with Copy Path.
 */
export function ShownFileCard(props: { file: ShownFile }) {
  const { file } = props;
  const mode = fileMode(file.path);
  const [read, setRead] = useState<ShownRead | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [full, setFull] = useState(false);
  // A thread on another computer keeps its files there: they are fetched from it (env1).
  const host = useStore((s) => (s.threadId ? s.remoteThreadHosts[s.threadId]?.environmentId : undefined));
  useEffect(() => {
    let live = true;
    void readOf(file.path, host).then((r) => live && setRead(r));
    return () => {
      live = false;
    };
  }, [file.path, host]);

  const Icon = ICONS[mode] ?? File;
  const title = file.title || t().untitled;
  const diagram = useMermaid(mode === "mermaid" && read?.kind === "text" ? read.text : null);
  const svg = diagram && "svg" in diagram ? diagram.svg : null;
  const toggle = () => setExpanded((e) => !e);
  const preview = previewOf(read, mode, { expanded, toggle, openFull: () => setFull(true), overflows, setOverflows, title, diagram });
  const visual = VISUAL.has(mode) && (!read || read.kind === "url" || (read.kind === "text" && !(diagram && "error" in diagram)));
  const expandable = !visual && read?.kind === "text" && (overflows || read.truncated || expanded);
  const gone = read?.kind === "missing";
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const pluginItems = usePluginMenuItems("file", menuAt ? fileTarget(file.path) : null);
  const m = l10n.shownFileMenu;
  const openMenu = (e: MouseEvent) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }));
  const actions = [
    { action: "shown-open-full", Icon: Expand, label: t().openFull, run: () => setFull(true) },
    { action: "shown-open", Icon: ExternalLink, label: t().openInDefaultApp, run: () => void window.commandslate.openShown(file.path, host) },
    { action: "shown-save", Icon: Download, label: t().saveCopy, run: () => void window.commandslate.saveShownCopy(file.path, host) },
    ...(svg ? [{ action: "shown-save-svg", Icon: FileImage, label: t().saveSvg, run: () => saveSvg(svg, file.path) }] : []),
  ];
  return (
    <div className={styles.frame} data-item="shown-file" data-mode={mode}>
      {visual ? (
        <div className={styles.visual} onContextMenu={openMenu}>
          {preview}
          {read && (
            <div className={styles.overlay}>
              {actions.map(({ action, Icon, label, run }) => (
                <IconButton key={action} aria-label={label} title={label} data-action={action} onClick={run}>
                  <Icon size={14} />
                </IconButton>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className={styles.card}>
          <div className={styles.head} onContextMenu={openMenu}>
            <div className={styles.title} title={file.path}>
              <Icon size={16} className={styles.icon} />
              <span className={styles.name}>{title}</span>
            </div>
            {preview && expandable && (
              <IconButton aria-label={expanded ? t().collapse : t().expand} title={expanded ? t().collapse : t().expand} data-action="shown-toggle" onClick={toggle}>
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </IconButton>
            )}
          </div>
          {preview && <div className={styles.preview}>{preview}</div>}
          {read && !gone && (
            <div className={styles.actions}>
              {actions.map(({ action, Icon, label, run }) => (
                <Button key={action} variant="quiet" data-action={action} onClick={run}>
                  <Icon size={14} />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="shown-file-menu">
          {preview && expandable && (
            <MenuItem data-action="shown-toggle" onClick={toggle}>
              {expanded ? m.collapse : m.expand}
            </MenuItem>
          )}
          {read && !gone && (
            <>
              <MenuItem data-action="shown-open-full" onClick={() => setFull(true)}>
                {m.openFull}
              </MenuItem>
              <MenuItem data-action="shown-open" onClick={() => void window.commandslate.openShown(file.path, host)}>
                {m.openInDefaultApp}
              </MenuItem>
              <MenuSeparator />
              <MenuItem data-action="shown-save" onClick={() => void window.commandslate.saveShownCopy(file.path, host)}>
                {m.saveCopy}
              </MenuItem>
              {svg && (
                <MenuItem data-action="shown-save-svg" onClick={() => saveSvg(svg, file.path)}>
                  {m.saveSvg}
                </MenuItem>
              )}
            </>
          )}
          {((preview && expandable) || (read && !gone)) && <MenuSeparator />}
          <MenuItem data-action="copy-path" onClick={() => void navigator.clipboard.writeText(file.path)}>
            {m.copyPath}
          </MenuItem>
          {pluginItems}
        </ContextMenu>
      )}
      {full && read && (
        <Dialog title={title} full onClose={() => setFull(false)}>
          <div className={styles.fullView}>{fullViewOf(read, mode, title, diagram)}</div>
        </Dialog>
      )}
    </div>
  );
}

/** Hands the drawn diagram to the window's download, which asks where to save it. */
function saveSvg(svg: string, path: string) {
  const name = (path.replace(/\\/g, "/").split("/").pop() ?? "").replace(/\.[^.]*$/, "") || "diagram";
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.svg`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type Box = { expanded: boolean; toggle: () => void; openFull: () => void; overflows: boolean; setOverflows: (v: boolean) => void; title: string; diagram: MermaidResult | null };

/** The inline preview, or null for a format nothing here draws. */
function previewOf(read: ShownRead | null, mode: FileMode, box: Box): ReactNode {
  // Not known yet: a little room for what will replace it.
  if (!read) return <div className={styles.pending} data-small={mode === "external" || mode === "unknown" || undefined} />;
  switch (read.kind) {
    case "missing":
      return <Quiet icon={<Unlink size={14} />}>{t().gone}</Quiet>;
    case "empty":
      return <Quiet icon={<FileText size={14} />}>{t().empty}</Quiet>;
    case "external":
      return <Quiet icon={<File size={14} />}>{read.extension ? t().noPreviewFor(read.extension.toUpperCase()) : t().noPreview}</Quiet>;
    case "url":
      // The window draws no PDF viewer: the buttons are its way in.
      if (mode === "pdf") return null;
      if (mode === "html") return <PageBox url={read.url} title={box.title} />;
      return <PictureBox url={read.url} box={box} />;
    case "text":
      if (!read.text.trim()) return null;
      if (mode === "mermaid") {
        if (!box.diagram) return <div className={styles.pending} />;
        if ("error" in box.diagram)
          return (
            <>
              <DiagramProblem error={box.diagram.error} />
              <DocBox text={read.text} truncated={read.truncated} mode="text" box={box} />
            </>
          );
        return <PictureBox url={svgDataUrl(box.diagram.svg)} box={box} />;
      }
      return <DocBox text={read.text} truncated={read.truncated} mode={mode} box={box} />;
  }
}

/** A picture that opens the full view on a click; the placeholder holds its place until it is decoded, so its row changes size once. */
function PictureBox(props: { url: string; box: Box }) {
  const { box } = props;
  if (!useDecoded(props.url)) return <div className={styles.pending} />;
  return (
    <button type="button" className={styles.picture} onClick={box.openFull}>
      <img src={props.url} alt={box.title} />
    </button>
  );
}

/** Why a Mermaid file did not draw: a line, then Mermaid's own words. */
function DiagramProblem(props: { error: string }) {
  return (
    <div className={styles.problem} data-item="diagram-problem">
      <Quiet icon={<AlertTriangle size={14} />}>{t().diagramFailed}</Quiet>
      <pre className={styles.problemDetail}>{props.error}</pre>
    </div>
  );
}

/** Each page's last height, so one scrolled back into view does not jump. */
const pageHeights = new Map<string, number>();

/** A live page at the height it reports (`main/localFiles.ts` adds the script that does); until then, and for one that never does, the stylesheet's. */
function PageBox(props: { url: string; title: string }) {
  const { url } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(pageHeights.get(url));
  useEffect(() => {
    const hear = (event: globalThis.MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const next = shownPageHeight(event.data);
      if (next === null) return;
      pageHeights.set(url, next);
      setHeight(next);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [url]);
  return <iframe ref={frame} className={styles.page} style={{ height }} src={url} sandbox={PAGE_SANDBOX} referrerPolicy="no-referrer" title={t().frameTitle(props.title)} />;
}

function DocBox(props: { text: string; truncated: boolean; mode: FileMode; box: Box }) {
  const { box } = props;
  const scroll = useRef<HTMLDivElement>(null);
  // Once known to overflow it stays so, or an expanded short one would lose its collapse button.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && !box.overflows && el.scrollHeight > el.clientHeight + 1) box.setOverflows(true);
  });
  const fade = !box.expanded && (box.overflows || props.truncated);
  return (
    <>
      <div className={styles.docBox} data-expanded={box.expanded || undefined}>
        <div className={styles.docScroll} ref={scroll}>
          <DocBody text={props.text} mode={props.mode} />
        </div>
        {fade && <div className={styles.fade} />}
      </div>
      {props.truncated && box.expanded && <Quiet icon={<Info size={14} />}>{t().truncated}</Quiet>}
    </>
  );
}

/** Markdown drawn, a table as a table, any other text as it is. */
function DocBody(props: { text: string; mode: FileMode }) {
  if (props.mode === "markdown") return <Markdown text={props.text} />;
  if (props.mode === "csv") {
    const rows = parseTable(props.text);
    return (
      <table className={styles.table}>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (i === 0 ? <th key={j}>{cell}</th> : <td key={j}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return <pre className={styles.text}>{props.text}</pre>;
}

/** The full view: the page or picture at the dialog's size, or the whole preview read. */
function fullViewOf(read: ShownRead, mode: FileMode, title: string, diagram: MermaidResult | null): ReactNode {
  if (read.kind === "text" && mode === "mermaid" && diagram) {
    if ("svg" in diagram) return <img className={styles.fullDiagram} src={svgDataUrl(diagram.svg)} alt={title} />;
    return (
      <div className={styles.fullDoc}>
        <DiagramProblem error={diagram.error} />
        <DocBody text={read.text} mode="text" />
      </div>
    );
  }
  if (read.kind === "url" && mode === "html") return <iframe className={styles.fullFrame} src={read.url} sandbox={PAGE_SANDBOX} referrerPolicy="no-referrer" title={t().frameTitle(title)} />;
  if (read.kind === "url" && mode !== "pdf") return <img className={styles.fullImage} src={read.url} alt={title} />;
  if (read.kind === "text")
    return (
      <div className={styles.fullDoc}>
        <DocBody text={read.text} mode={mode} />
        {read.truncated && <Quiet icon={<Info size={14} />}>{t().truncated}</Quiet>}
      </div>
    );
  if (read.kind === "external") return <Quiet icon={<File size={14} />}>{read.extension ? t().noPreviewFor(read.extension.toUpperCase()) : t().noPreview}</Quiet>;
  if (read.kind === "empty") return <Quiet icon={<FileText size={14} />}>{t().empty}</Quiet>;
  return <Quiet icon={<File size={14} />}>{t().noPreview}</Quiet>;
}

function Quiet(props: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className={styles.quiet}>
      {props.icon}
      <span>{props.children}</span>
    </p>
  );
}

/** Rows of a CSV or TSV, quotes honoured, at most 200 of them. */
function parseTable(text: string): string[][] {
  const tab = !text.split("\n", 1)[0]!.includes(",") && text.includes("\t");
  const separator = tab ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < 200; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === separator) row.push(cell), (cell = "");
    else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if ((cell || row.length) && rows.length < 200) rows.push([...row, cell]);
  return rows;
}
