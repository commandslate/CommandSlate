import { ArrowLeft, ArrowRight, Camera, Code, Copy, Cookie, Ellipsis, ExternalLink, FileCode, Import, MonitorSmartphone, RefreshCcw, RotateCw, ScrollText, SquareDashedMousePointer, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./AddressBar.module.scss";

/**
 * Back, forward, reload, the address with the page out in the operator's own
 * browser at its end, the dev servers, a screenshot to the clipboard, and a
 * menu of the rest: its address, an HTML file from disk, a reload past the
 * cache, DevTools, muting, the logs of the server behind the page, and the
 * Browser's cookies (brought in from a file, or cleared) and cache. Enter
 * loads what is typed.
 */
export function AddressBar(props: {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onGo: (typed: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  /** Absent while there is no page to act on. */
  page?: {
    onScreenshot: () => void;
    onHardReload: () => void;
    onDevTools: () => void;
    /** Whether the page is silenced, and its switch; absent where it cannot be. */
    muted?: boolean;
    onMute?: () => void;
  };
  /** The dev servers menu, where there is a workspace to have them. */
  servers?: ReactNode;
  /** Opens a web page file the operator picks. */
  onOpenFile?: () => void;
  /** Shows the output of the dev server behind this page; absent when none serves it. */
  onServerLogs?: () => void;
  /** Brings in cookies from a file the operator picks. */
  onImportCookies?: () => void;
  /** The switch into the Sizes canvas (the page at several device sizes) and back; absent where there is none. */
  sizes?: { on: boolean; onToggle: () => void };
  /** Pointing at something on the page for the chat; absent where there is no chat to take it. */
  pick?: { on: boolean; onToggle: () => void };
  onClearCookies: () => void;
  onClearCache: () => void;
}) {
  const [typed, setTyped] = useState(props.url);
  // The field shows where the page is, until someone types in it.
  useEffect(() => setTyped(props.url), [props.url]);
  const { page } = props;
  return (
    <div className={styles.bar}>
      <IconButton title={l10n.browserBack} disabled={!props.canGoBack} onClick={props.onBack}>
        <ArrowLeft size={15} />
      </IconButton>
      <IconButton title={l10n.browserForward} disabled={!props.canGoForward} onClick={props.onForward}>
        <ArrowRight size={15} />
      </IconButton>
      <IconButton title={props.loading ? l10n.browserStop : l10n.browserReload} disabled={!props.url} onClick={props.onReload}>
        {props.loading ? <X size={15} /> : <RotateCw size={14} />}
      </IconButton>
      <span className={styles.field}>
        <input
          className={styles.address}
          placeholder={l10n.browserAddress}
          value={typed}
          spellCheck={false}
          data-action="address"
          data-loading={props.loading || undefined}
          data-outside={props.url ? "" : undefined}
          onChange={(e) => setTyped(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") props.onGo(typed);
            if (e.key === "Escape") setTyped(props.url);
          }}
        />
        {/* The main process opens a new window's address in the operator's browser. */}
        {props.url && (
          <button className={styles.outside} title={l10n.browserOpenOutside} aria-label={l10n.browserOpenOutside} data-action="browser-open-outside" onClick={() => window.open(props.url)}>
            <ExternalLink size={13} />
          </button>
        )}
      </span>
      {props.servers}
      {props.sizes && (
        <IconButton
          title={props.sizes.on ? l10n.browserSizesOff : l10n.browserSizesOn}
          aria-label={props.sizes.on ? l10n.browserSizesOff : l10n.browserSizesOn}
          aria-pressed={props.sizes.on}
          data-action="browser-sizes"
          onClick={props.sizes.onToggle}
        >
          <MonitorSmartphone size={15} />
        </IconButton>
      )}
      {props.pick && (
        <IconButton
          title={props.pick.on ? l10n.browserPickStop : l10n.browserPick}
          aria-label={props.pick.on ? l10n.browserPickStop : l10n.browserPick}
          aria-pressed={props.pick.on}
          disabled={!page}
          data-action="browser-pick"
          onClick={props.pick.onToggle}
        >
          <SquareDashedMousePointer size={15} />
        </IconButton>
      )}
      <IconButton title={l10n.browserCopyScreenshot} aria-label={l10n.browserCopyScreenshot} disabled={!page} data-action="browser-screenshot" onClick={page?.onScreenshot}>
        <Camera size={14} />
      </IconButton>
      <Menu
        right
        trigger={(open, toggle) => (
          <IconButton title={l10n.browserMore} aria-label={l10n.browserMore} aria-expanded={open} data-action="browser-more" onClick={toggle}>
            <Ellipsis size={15} />
          </IconButton>
        )}
      >
        {(close) => (
          <>
            <MenuItem icon={<Copy size={14} />} disabled={!props.url} onClick={() => (void navigator.clipboard.writeText(props.url).catch(() => undefined), close())}>
              {l10n.browserCopyAddress}
            </MenuItem>
            {props.onOpenFile && (
              <MenuItem icon={<FileCode size={14} />} data-action="browser-open-file" onClick={() => (props.onOpenFile?.(), close())}>
                {l10n.browserOpenFile}
              </MenuItem>
            )}
            <MenuItem icon={<RefreshCcw size={14} />} disabled={!page} onClick={() => (page?.onHardReload(), close())}>
              {l10n.browserHardReload}
            </MenuItem>
            <MenuItem icon={<Code size={14} />} disabled={!page} data-action="browser-devtools" onClick={() => (page?.onDevTools(), close())}>
              {l10n.browserDevTools}
            </MenuItem>
            {page?.onMute && (
              <MenuItem icon={page.muted ? <Volume2 size={14} /> : <VolumeX size={14} />} data-action="browser-mute" onClick={() => (page.onMute?.(), close())}>
                {page.muted ? l10n.browserUnmute : l10n.browserMute}
              </MenuItem>
            )}
            {props.servers && (
              <MenuItem
                icon={<ScrollText size={14} />}
                disabled={!props.onServerLogs}
                hint={props.onServerLogs ? undefined : l10n.browserServerLogsNone}
                data-action="browser-server-logs"
                onClick={() => (props.onServerLogs?.(), close())}
              >
                {l10n.browserServerLogs}
              </MenuItem>
            )}
            <MenuSeparator />
            {props.onImportCookies && (
              <MenuItem icon={<Import size={14} />} hint={l10n.browserImportCookiesHint} data-action="browser-import-cookies" onClick={() => (props.onImportCookies?.(), close())}>
                {l10n.browserImportCookies}
              </MenuItem>
            )}
            <MenuItem icon={<Cookie size={14} />} data-action="browser-clear-cookies" onClick={() => (props.onClearCookies(), close())}>
              {l10n.browserClearCookies}
            </MenuItem>
            <MenuItem icon={<Trash2 size={14} />} data-action="browser-clear-cache" onClick={() => (props.onClearCache(), close())}>
              {l10n.browserClearCache}
            </MenuItem>
          </>
        )}
      </Menu>
    </div>
  );
}
