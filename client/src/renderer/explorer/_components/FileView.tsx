// One open file: where it sits in its repo, then its text with line numbers,
// a markdown file as a page, or a picture. Source is read-only; markdown and
// SVG have a Preview / Edit switch and save with the Save file shortcut.
import { ChevronRight, Code as CodeIcon, Download, ExternalLink, Eye, FolderOpen, Globe, Info, Pencil, Save, TriangleAlert, X } from "lucide-react";
import { Fragment, useState } from "react";

import { Markdown } from "../../chat/_components/Markdown.tsx";
import { chordLabel, triggered, useBindings } from "../../lib/keybindings.ts";
import { leaf } from "../../lib/paths.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { openInItems } from "../../open-in/OpenInItems.tsx";
import { deckCheckouts, getState, hostFileAt, isRemoteThread, isTeammateScratch, openFolder, openScratchPage, saveHostCopy, useStore, type OpenFile } from "../../store.ts";
import { Menu } from "../../ui/Menu.tsx";
import { Code } from "../../ui/Code.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note } from "../../ui/Text.tsx";
import { cx } from "../../ui/cx.ts";
import { readFile } from "../_lib/files.ts";
import { EDITABLE, useEditable } from "../_lib/useEditable.ts";
import styles from "./FileView.module.scss";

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
  // Markdown and SVG are edited as they are on disk: on this machine, or saved on the one the thread runs on.
  const source = useEditable(checkout && EDITABLE.test(name) && (!remote || host) ? `${checkout}/${path}` : null, host);
  const editable = source.text !== null;
  const saveChord = useBindings().chords.saveFile;
  const platform = useStore((s) => s.machine?.platform);
  const apps = useStore((s) => s.openInApps);
  // A markdown or SVG file opens as the page or picture it is; a line asked for shows its source.
  const [preview, setPreview] = useState((markdown || svg) && line === undefined);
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
        {editable ? (
          <>
            <div className={styles.modes} role="group">
              <button className={cx(styles.mode, preview && styles.on)} aria-pressed={preview} data-action="file-preview" onClick={() => setPreview(true)}>
                <Eye size={13} />
                {l10n.filePreview}
              </button>
              <button className={cx(styles.mode, !preview && styles.on)} aria-pressed={!preview} data-action="file-edit" onClick={() => setPreview(false)}>
                <Pencil size={13} />
                {l10n.fileEdit}
              </button>
            </div>
            {!preview && source.dirty && <span className={styles.dirty} data-part="file-dirty" />}
            {!preview && (
              <IconButton title={l10n.fileSave(chordLabel(saveChord, platform))} disabled={!source.dirty} data-action="file-save" onClick={() => void source.save()}>
                <Save size={14} />
              </IconButton>
            )}
          </>
        ) : (
          markdown &&
          readable && (
            <IconButton title={preview ? l10n.showSource : l10n.showPreview} aria-pressed={preview} data-action="toggle-preview" onClick={() => setPreview(!preview)}>
              {preview ? <CodeIcon size={14} /> : <Eye size={14} />}
            </IconButton>
          )
        )}
        {page && (
          <IconButton title={l10n.openPageInDeck} data-action="open-page-in-deck" onClick={() => void openScratchPage(path)}>
            <Globe size={14} />
          </IconButton>
        )}
        {body?.text !== undefined && <CopyButton text={editable ? source.text! : body.text} />}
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
      {source.status && (
        <div className={cx(styles.status, source.status.error && styles.failed)} role="status" data-part="file-status">
          {source.status.error ? <TriangleAlert size={14} /> : <Info size={14} />}
          <span className={styles.statusText}>{source.status.text}</span>
          <IconButton title={l10n.fileDismissStatus} onClick={source.clearStatus}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      {editable ? (
        <div className={styles.scroll}>
          {preview ? (
            svg ? (
              <img className={styles.image} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.text!)}`} alt={name} />
            ) : (
              <div className={styles.page}>
                <Markdown text={source.text!} />
              </div>
            )
          ) : (
            <textarea
              className={styles.editor}
              value={source.text!}
              spellCheck={false}
              data-field="file-source"
              onChange={(e) => source.setText(e.target.value)}
              onKeyDown={(e) => {
                if (!triggered("saveFile", e)) return;
                e.preventDefault();
                void source.save();
              }}
            />
          )}
        </div>
      ) : (
        <div className={styles.scroll}>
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
          {body && !readable && body.kind !== "image" && <EmptyState>{l10n.fileNotShown}</EmptyState>}
        </div>
      )}
      {!editable && body?.truncated && <Note>{l10n.fileCut}</Note>}
    </div>
  );
}
