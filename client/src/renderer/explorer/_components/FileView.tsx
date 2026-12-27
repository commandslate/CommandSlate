// One open file: where it sits in its repo, then its text with line numbers,
// a markdown file as a page, or a picture. A text file of the checkout has a
// View (or Preview) / Edit switch and saves with the Save file shortcut; one
// that cannot be edited safely says why and is only shown.
import { ChevronRight, Code as CodeIcon, Download, ExternalLink, Eye, FolderOpen, Globe, Info, Pencil, Save, TriangleAlert, X } from "lucide-react";
import { Fragment, useState } from "react";

import { Markdown } from "../../chat/_components/Markdown.tsx";
import { chordLabel, useBindings } from "../../lib/keybindings.ts";
import { leaf } from "../../lib/paths.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { openInItems } from "../../open-in/OpenInItems.tsx";
import { deckCheckouts, editSourceAt, getState, hostFileAt, isRemoteThread, isTeammateScratch, openFolder, openScratchPage, saveHostCopy, useStore, type OpenFile } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Menu } from "../../ui/Menu.tsx";
import { Code } from "../../ui/Code.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note } from "../../ui/Text.tsx";
import { cx } from "../../ui/cx.ts";
import { readFile } from "../_lib/files.ts";
import { clearStatus, editFile, isDirty, keepMine, saveFile, takeTheirs, useFileEdit } from "../_lib/edits.ts";
import styles from "./FileView.module.scss";
import { SourceEditor } from "./SourceEditor.tsx";

const MARKDOWN = /\.(md|mdx|markdown)$/i;
const SVG = /\.svg$/i;
const HTML = /\.html?$/i;

export function FileView(props: { file: OpenFile; hidden: boolean }) {
  const { repo, path, line } = props.file;
  const body = useRead(`${repo} ${path}`, () => readFile(repo, path));
  const checkout = useStore((s) => deckCheckouts(s).find((c) => leaf(c.folder) === repo)?.path);
  const name = leaf(path);
  // A page in a teammate's scratch folder opens, served, in its deck's Browser.
  const page = useStore((s) => HTML.test(name) && isTeammateScratch(s, deckCheckouts(s).find((c) => leaf(c.folder) === repo)?.folder));
  const readable = body?.kind === "text" || body?.kind === "markdown";
  const markdown = body?.kind === "markdown" || MARKDOWN.test(name);
  const svg = SVG.test(name);
  // A thread on another computer: its files are read, edited and copied from there (files1).
  const onHost = useStore((s) => hostFileAt(s, repo, path) !== null);
  const host = onHost ? hostFileAt(getState(), repo, path) : null;
  const remote = useStore((s) => isRemoteThread(s, s.threadId));
  // Edited as it is on disk, on whichever computer that is. A picture's bytes are not asked for as text.
  const source = checkout && body !== undefined && body?.kind !== "image" ? editSourceAt(getState(), repo, path) : null;
  const edit = useFileEdit(source, !props.hidden);
  const editable = edit.state === "text";
  const dirty = isDirty(edit);
  const saveChord = useBindings().chords.saveFile;
  const platform = useStore((s) => s.machine?.platform);
  const apps = useStore((s) => s.openInApps);
  // A markdown or SVG file opens as the page or picture it is; a line asked for shows its source.
  const [preview, setPreview] = useState((markdown || svg) && line === undefined);
  const [editing, setEditing] = useState(false);
  const rendered = markdown || svg;
  const crumbs = [repo, ...path.split("/")];
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return (
    // A selection in its text or its page can be cited into the composer, by line where it has lines.
    <div className={styles.view} hidden={props.hidden} data-file={`${repo}/${path}`} data-cite="file" data-cite-path={path} data-cite-repo={repo}>
      <div className={styles.head}>
        {/* The crumbs take the slack, so the buttons sit at the far right. */}
        <div className={styles.crumbs} title={`${repo}/${path}`}>
          {crumbs.map((part, i) => (
            <Fragment key={i}>
              {i > 0 && <ChevronRight size={12} className={styles.chevron} />}
              <span className={i === crumbs.length - 1 ? styles.last : undefined}>{part}</span>
            </Fragment>
          ))}
        </div>
        {editable && (
          <div className={styles.modes} role="group">
            <button className={cx(styles.mode, !editing && styles.on)} aria-pressed={!editing} data-action="file-preview" onClick={() => (setEditing(false), setPreview(rendered))}>
              <Eye size={13} />
              {rendered ? l10n.filePreview : l10n.fileView}
            </button>
            <button className={cx(styles.mode, editing && styles.on)} aria-pressed={editing} data-action="file-edit" onClick={() => setEditing(true)}>
              <Pencil size={13} />
              {l10n.fileEdit}
            </button>
          </div>
        )}
        {(dirty || (editable && editing)) && (
          <>
            {dirty && <span className={styles.dirty} title={l10n.fileUnsaved(name)} data-part="file-dirty" />}
            <IconButton
              title={l10n.fileSave(chordLabel(saveChord, platform))}
              disabled={!dirty || edit.saving || edit.conflict !== null}
              data-action="file-save"
              onClick={() => saveFile(edit.source)}
            >
              <Save size={14} />
            </IconButton>
          </>
        )}
        {!editable && markdown && readable && (
          <IconButton title={preview ? l10n.showSource : l10n.showPreview} aria-pressed={preview} data-action="toggle-preview" onClick={() => setPreview(!preview)}>
            {preview ? <CodeIcon size={14} /> : <Eye size={14} />}
          </IconButton>
        )}
        {page && (
          <IconButton title={l10n.openPageInDeck} data-action="open-page-in-deck" onClick={() => void openScratchPage(path)}>
            <Globe size={14} />
          </IconButton>
        )}
        {(editable || body?.text !== undefined) && <CopyButton text={editable ? edit.text : body!.text!} />}
        {checkout && (
          <Menu
            right
            trigger={(open, toggle) => (
              <IconButton title={l10n.openInMenu} aria-haspopup="menu" aria-expanded={open} data-action="open-in" onClick={toggle}>
                <ExternalLink size={14} />
              </IconButton>
            )}
          >
            {(close) => openInItems({ apps, file: true, paths: [`${checkout}/${path}`], done: close, host })}
          </Menu>
        )}
        {checkout && (!remote || host) && (
          <IconButton
            title={host ? l10n.environments.saveCopyHere : l10n.openContainingFolder}
            data-action={host ? "save-copy-here" : "open-containing-folder"}
            onClick={() => (host ? void saveHostCopy(host) : openFolder(folder ? `${checkout}/${folder}` : checkout))}
          >
            {host ? <Download size={14} /> : <FolderOpen size={14} />}
          </IconButton>
        )}
      </div>
      {editable && edit.conflict && (
        <div className={cx(styles.status, styles.failed)} role="alert" data-part="file-conflict">
          <TriangleAlert size={14} />
          <span className={styles.statusText}>{edit.conflict.kind === "text" ? l10n.fileChanged : edit.conflict.why === "missing" ? l10n.fileDeleted : l10n.fileNowRefused}</span>
          <Button variant="subtle" data-action="file-take-theirs" disabled={edit.saving} onClick={() => takeTheirs(edit.source)}>
            {edit.conflict.kind === "text" ? l10n.fileTakeTheirs : l10n.fileDiscard}
          </Button>
          {(edit.conflict.kind === "text" || edit.conflict.why === "missing") && (
            <Button variant="subtle" data-action="file-keep-mine" disabled={edit.saving} onClick={() => keepMine(edit.source)}>
              {edit.conflict.kind === "text" ? l10n.fileKeepMine : l10n.fileMakeAgain}
            </Button>
          )}
        </div>
      )}
      {editable && edit.status && (
        <div className={cx(styles.status, edit.status.error && styles.failed)} role="status" data-part="file-status">
          {edit.status.error ? <TriangleAlert size={14} /> : <Info size={14} />}
          <span className={styles.statusText}>{edit.status.text}</span>
          <IconButton title={l10n.fileDismissStatus} onClick={() => clearStatus(edit.source)}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className={styles.scroll}>
        {editable ? (
          editing ? (
            <SourceEditor text={edit.text} fileName={name} wrap={markdown} onChange={(text) => editFile(edit.source, text)} onSave={() => saveFile(edit.source)} />
          ) : preview && svg ? (
            <img className={styles.image} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(edit.text)}`} alt={name} />
          ) : preview && markdown ? (
            <div className={styles.page}>
              <Markdown text={edit.text} />
            </div>
          ) : (
            <Code text={edit.text} fileName={name} line={line} />
          )
        ) : (
          <>
            {body === null && <EmptyState>{l10n.fileUnreadable}</EmptyState>}
            {readable &&
              (preview && markdown ? (
                <div className={styles.page}>
                  <Markdown text={body.text ?? ""} />
                </div>
              ) : (
                <Code text={body.text ?? ""} fileName={name} line={line} />
              ))}
            {body?.kind === "image" && <img className={styles.image} src={`data:${body.mime};base64,${body.data}`} alt={name} />}
            {body && !readable && body.kind !== "image" && <EmptyState>{edit.state === "refused" && (edit.why === "tooLarge" || edit.why === "encoding") ? l10n.fileRefused[edit.why] : l10n.fileNotShown}</EmptyState>}
          </>
        )}
      </div>
      {!editable && body?.truncated && <Note>{l10n.fileCut}</Note>}
      {readable && edit.state === "refused" && (
        <div data-part="file-refused">
          <Note>{edit.why === "failed" && edit.os ? `${l10n.fileRefused.failed}: ${edit.os}` : l10n.fileRefused[edit.why]}</Note>
        </div>
      )}
    </div>
  );
}
