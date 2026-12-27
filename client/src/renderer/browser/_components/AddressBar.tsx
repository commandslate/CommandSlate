import { ArrowLeft, ArrowRight, Camera, Code, Copy, Cookie, Ellipsis, ExternalLink, MonitorSmartphone, RefreshCcw, RotateCw, SquareDashedMousePointer, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./AddressBar.module.scss";

/**
 * Back, forward, reload, the address, a screenshot to the clipboard, and a
 * menu of the rest: the page out in the operator's own browser, its address,
 * a reload past the cache, DevTools, and clearing the Browser's cookies or
 * cache. Enter loads what is typed.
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
  };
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
      <input
        className={styles.address}
        placeholder={l10n.browserAddress}
        value={typed}
        spellCheck={false}
        data-action="address"
        data-loading={props.loading || undefined}
        onChange={(e) => setTyped(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") props.onGo(typed);
          if (e.key === "Escape") setTyped(props.url);
        }}
      />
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
            {/* The main process opens a new window's address in the operator's browser. */}
            <MenuItem icon={<ExternalLink size={14} />} disabled={!props.url} onClick={() => (window.open(props.url), close())}>
              {l10n.browserOpenOutside}
            </MenuItem>
            <MenuItem icon={<Copy size={14} />} disabled={!props.url} onClick={() => (void navigator.clipboard.writeText(props.url).catch(() => undefined), close())}>
              {l10n.browserCopyAddress}
            </MenuItem>
            <MenuItem icon={<RefreshCcw size={14} />} disabled={!page} onClick={() => (page?.onHardReload(), close())}>
              {l10n.browserHardReload}
            </MenuItem>
            <MenuItem icon={<Code size={14} />} disabled={!page} data-action="browser-devtools" onClick={() => (page?.onDevTools(), close())}>
              {l10n.browserDevTools}
            </MenuItem>
            <MenuSeparator />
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
