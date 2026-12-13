import { Check, Folder, Search, Settings, Split, SquareTerminal, MessagesSquare, Rocket, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { LookPreview } from "../../backdrop/LookPreview.tsx";
import { endPreview, previewKnob, useGlassKnobs } from "../../backdrop/_lib/knobs.ts";
import { l10n } from "../../l10n.ts";
import { BACKDROP_OFF, SCENE_LOOKS } from "../../lib/backdrops.ts";
import { importBackdrop, pickBackdrop, pickTheme, removeBackdrop, useLooks, useShownLook } from "../../lib/looks.ts";
import { pluginPageKey } from "../../lib/pluginPages.ts";
import { SIDEBAR_ROWS, useHiddenPluginPages, useSetting, useSidebarRows, type SidebarRow } from "../../lib/settings.ts";
import { usePlugins } from "../../plugins/_lib/plugins.ts";
import { setPluginPageShown } from "../../plugins/_lib/switches.ts";
import { defaultIsDark, holdsRetiredTheme, pinnedTheme, SCENE_THEMES, sideOf, THEME_PAIRS, VISIONS, wornBuiltIn, type ThemePair as Pair, type ThemeSide, type Vision } from "../../lib/theme.ts";
import { pickFiles, setSetting, setSettings, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { nativeMenusAvailable } from "../../ui/Menu.tsx";
import { Select } from "../../ui/Select.tsx";
import { Slider } from "../../ui/Slider.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import styles from "./AppearanceSection.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import { ThemePair } from "./ThemePair.tsx";
import { SubThreadRowsGroup } from "./SubThreadRowsGroup.tsx";
import { ThreadRowsGroup } from "./ThreadRowsGroup.tsx";

const ROW_NAMES: Record<SidebarRow, string> = {
  team: l10n.prefs.sidebarTeam,
};

/**
 * A row for each installed plugin's page that has one in the thread list:
 * shown while its plugin is on and the page is not hidden. Turning one on turns
 * its plugin on too; turning it off hides the row and leaves the plugin running.
 */
function PluginPageRows() {
  const installed = usePlugins((s) => s.installed);
  const hidden = useHiddenPluginPages();
  const [refused, setRefused] = useState<string | null>(null);
  const pages = (installed ?? []).flatMap((p) => (p.manifest.contributes?.pages ?? []).filter((page) => page.sidebar !== false).map((page) => ({ p, page })));
  return (
    <>
      {pages.map(({ p, page }) => {
        const plugin = p.manifest.id;
        const shown = p.enabled && !hidden.includes(pluginPageKey(plugin, page.id));
        const set = (on: boolean) => {
          setRefused(null);
          setPluginPageShown(plugin, page.id, on, p.enabled).catch((e: Error) => setRefused(e.message));
        };
        return (
          <SettingRow key={`${plugin}/${page.id}`} name={page.title} about={l10n.prefs.sidebarPluginPage(p.manifest.name, p.enabled)}>
            <Switch on={shown} label={page.title} data-setting={`pluginPages.${plugin}/${page.id}`} onChange={set} />
          </SettingRow>
        );
      })}
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}

/** Settings, folder, split, terminal, search, forum, deploy and delete, drawn in the pack. */
const ICON_PREVIEW = [Settings, Folder, Split, SquareTerminal, Search, MessagesSquare, Rocket, Trash2];

type Pack = "material" | "lucide" | "phosphor";

/** Language, sidebar rows, theme and the rest of how the app looks. */
export function AppearanceSection() {
  const stored = useStore((s) => s.settings);
  const { themes: saved } = useLooks();
  const pinned = pinnedTheme(stored, saved);
  const dark = defaultIsDark(stored);
  const [pickRefused, setPickRefused] = useState<string | null>(null);
  const pick = (key: string | null) => {
    setPickRefused(null);
    pickTheme(key).catch((e: Error) => setPickRefused(e.message));
  };
  // The side worn, of which built-in theme; null under a scene or a saved theme, which have the one side.
  const worn = sideOf(wornBuiltIn(stored, saved));
  const pickSide = (pair: Pair, side: ThemeSide) => {
    // Default is worn with nothing pinned, so its side is Dark mode's; any other theme's side is a theme of its own.
    if (pair.key !== "default") return pick(pair[side]);
    // Clearing the pin also drops a retired theme, which would keep Default dark whatever the mode. The
    // pin and the mode go in the one ask: two would cross, and the second reply could bring the pin back.
    setPickRefused(null);
    const unpin = pinned !== null || holdsRetiredTheme(stored);
    setSettings(unpin ? { themeId: null, themeMode: side } : { themeMode: side }).catch((e: Error) => setPickRefused(e.message));
  };
  const setDark = (on: boolean) => {
    if (worn) pickSide(worn.pair, on ? "dark" : "light");
  };
  const vision = (VISIONS.find((v) => v === stored.colorVision) ?? "standard") as Vision;
  const pack = useSetting("iconPack") as Pack;
  const menuStyle = useSetting("menuStyle") === "system" ? "system" : "themed";
  const language = useSetting("language");
  const rows = useSidebarRows();
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);

  const setRow = (row: SidebarRow, on: boolean) => {
    const next = SIDEBAR_ROWS.filter((each) => (each === row ? on : rows.includes(each)));
    save("sidebarRows", next);
  };

  return (
    <>
      <SettingGroup title={l10n.prefs.sidebar}>
        <SettingBlock about={l10n.prefs.sidebarNote} />
        {SIDEBAR_ROWS.map((row) => (
          <SettingRow key={row} name={ROW_NAMES[row]}>
            <Switch on={rows.includes(row)} label={ROW_NAMES[row]} data-setting={`sidebarRows.${row}`} onChange={(on) => setRow(row, on)} />
          </SettingRow>
        ))}
        <PluginPageRows />
      </SettingGroup>

      <SettingGroup title={l10n.prefs.language}>
        <SettingRow name={l10n.prefs.languageTitle} about={l10n.prefs.languageSubtitle} {...defaultOf("language")}>
          <Select
            label={l10n.prefs.languageTitle}
            value={language === "en" ? "en" : "system"}
            options={[
              { value: "system", label: l10n.prefs.languageSystem },
              { value: "en", label: l10n.prefs.languageEnglish },
            ]}
            onChange={(picked) => save("language", picked === "system" ? null : picked)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.theme}>
        <SettingBlock>
          <div className={styles.themes} role="radiogroup" aria-label={l10n.prefs.theme}>
            {/* Each built-in theme is one card with a light half and a dark half; a half picks that side. */}
            {THEME_PAIRS.map((pair) => (
              <ThemePair
                key={pair.key}
                tile={pair.key}
                label={l10n.prefs.themePairs[pair.key]}
                light={pair.light}
                dark={pair.dark}
                picked={worn?.pair === pair ? worn.side : null}
                onPick={(side) => pickSide(pair, side)}
              />
            ))}
            {/* The themes an agent saved, after the built-ins; a name is the author's own. */}
            {saved.map((theme) => (
              <ThemeTile
                key={theme.key}
                theme={theme.key}
                label={theme.name}
                sublabel={theme.dark ? l10n.prefs.themeDark : l10n.prefs.themeLight}
                picked={pinned === theme.key}
                onPick={() => pick(theme.key)}
              />
            ))}
          </div>
        </SettingBlock>
        <SettingBlock name={l10n.prefs.themeScenesTitle} about={l10n.prefs.themeScenes}>
          <div className={styles.themes} role="radiogroup" aria-label={l10n.prefs.themeScenesTitle}>
            {SCENE_THEMES.map((theme) => (
              <ThemeTile
                key={theme.key}
                theme={theme.key}
                label={l10n.themes[theme.key]}
                sublabel={l10n.prefs.themeScene}
                picked={pinned === theme.key}
                preview={SCENE_LOOKS[theme.key] && <LookPreview look={SCENE_LOOKS[theme.key]} />}
                onPick={() => pick(theme.key)}
              />
            ))}
          </div>
        </SettingBlock>
        <SettingRow name={l10n.prefs.colorVision} about={l10n.prefs.colorVisionSubtitle} words="colour blind protanopia deuteranopia tritanopia" {...defaultOf("colorVision")}>
          <Select
            label={l10n.prefs.colorVision}
            value={vision}
            options={VISIONS.map((v) => ({ value: v, label: l10n.prefs.colorVisions[v] }))}
            onChange={(picked) => save("colorVision", picked === "standard" ? null : picked)}
          />
        </SettingRow>
        {/* A scene or a saved theme has the one side, so the row goes inert rather than vanishing. */}
        <SettingRow name={l10n.prefs.darkMode} about={worn ? l10n.prefs.darkModeSubtitle : l10n.prefs.darkModePinned} disabled={!worn} {...defaultOf("themeMode")}>
          <Switch on={worn ? worn.side === "dark" : dark} label={l10n.prefs.darkMode} disabled={!worn} data-setting="themeMode" onChange={setDark} />
        </SettingRow>
      </SettingGroup>

      <BackdropGroup onRefused={setPickRefused} />

      {/* Thread menus deep-link here: `general#threadRows`. */}
      <div data-settings-part="threadRows">
        <ThreadRowsGroup />
      </div>
      <div data-settings-part="subThreadRows">
        <SubThreadRowsGroup />
      </div>

      <SettingGroup title={l10n.prefs.icons}>
        <SettingRow name={l10n.prefs.iconPack} about={l10n.prefs.iconPackSubtitle} words="icon pack material phosphor lucide" {...defaultOf("iconPack")}>
          <Select
            label={l10n.prefs.iconPack}
            value={pack}
            options={(["material", "lucide", "phosphor"] as const).map((p) => ({ value: p, label: l10n.prefs.iconPacks[p] }))}
            onChange={(picked) => save("iconPack", picked === "lucide" ? null : picked)}
          />
        </SettingRow>
        <SettingBlock>
          <div className={styles.glyphs}>
            {ICON_PREVIEW.map((Glyph, i) => (
              <Glyph key={i} size={18} />
            ))}
          </div>
        </SettingBlock>
      </SettingGroup>

      {/* Only where menus have a native form (macOS); elsewhere they are always themed. */}
      {nativeMenusAvailable() && (
        <SettingGroup title={l10n.prefs.menus}>
          <SettingRow name={l10n.prefs.menuStyle} about={l10n.prefs.menuStyleSubtitle} words="menu menus native system macos themed right click context dropdown popup" {...defaultOf("menuStyle")}>
            <Select
              label={l10n.prefs.menuStyle}
              value={menuStyle}
              options={(["themed", "system"] as const).map((s) => ({ value: s, label: l10n.prefs.menuStyles[s] }))}
              onChange={(picked) => save("menuStyle", picked === "themed" ? null : picked)}
            />
          </SettingRow>
        </SettingGroup>
      )}

      {(refused ?? pickRefused) && <Refusal>{refused ?? pickRefused}</Refusal>}
    </>
  );
}

/**
 * What shows behind the app: the theme's own look, nothing, or a saved
 * backdrop (an agent's, or a file the operator added), and while one shows
 * the glass and tint dials, which show as they are dragged and are written
 * when the drag ends.
 */
function BackdropGroup(props: { onRefused: (reason: string | null) => void }) {
  const { onRefused } = props;
  const { backdrop: chosen, backdrops } = useLooks();
  const shown = useShownLook();
  const knobs = useGlassKnobs();
  const run = (work: Promise<void>) => {
    onRefused(null);
    work.catch((e: Error) => onRefused(e.message));
  };
  const add = async () => {
    const paths = await pickFiles({ message: l10n.prefs.backdropAddMessage, prompt: l10n.prefs.backdropAddPrompt });
    // Each is added and shown in turn, so the last picked is the one on.
    for (const path of paths) await importBackdrop(path);
  };
  const picked = backdrops.find((b) => b.id === chosen);
  const defaultOf = useDefaultOf((key, value) => run(setSetting(key, value)));
  return (
    <SettingGroup title={l10n.prefs.backdrop}>
      <SettingBlock about={l10n.prefs.backdropSubtitle}>
        <div className={styles.themes} role="radiogroup" aria-label={l10n.prefs.backdrop}>
          <ThemeTile label={l10n.prefs.backdropTheme} sublabel={l10n.prefs.backdropThemeSublabel} picked={chosen === null} split tile="theme" onPick={() => run(pickBackdrop(null))} />
          <ThemeTile label={l10n.prefs.backdropOff} sublabel={l10n.prefs.backdropOffSublabel} picked={chosen === BACKDROP_OFF} split tile={BACKDROP_OFF} onPick={() => run(pickBackdrop(BACKDROP_OFF))} />
          {backdrops.map((b) => (
            <ThemeTile
              key={b.id}
              label={b.name}
              sublabel={b.look ? l10n.prefs.backdropSaved : l10n.prefs.backdropBroken}
              picked={chosen === b.id}
              tile={b.id}
              preview={b.look ? <LookPreview look={b.look} /> : <span className={styles.scene} />}
              onPick={() => b.look && run(pickBackdrop(b.id))}
            />
          ))}
        </div>
      </SettingBlock>
      <SettingBlock>
        <span className={styles.actions}>
          <Button variant="subtle" data-action="backdropAdd" onClick={() => run(add())}>
            {l10n.prefs.backdropAdd}
          </Button>
          {picked && (
            <Button variant="subtle" data-action="backdropRemove" onClick={() => run(removeBackdrop(picked.id))}>
              {l10n.prefs.backdropRemove(picked.name)}
            </Button>
          )}
        </span>
      </SettingBlock>
      {shown && (
        <>
          <SettingBlock name={l10n.prefs.backdropClarity} about={l10n.prefs.backdropClaritySubtitle} {...defaultOf("backdropClarity")}>
            <KnobDial knob="clarity" setting="backdropClarity" value={knobs.clarity} low={l10n.prefs.backdropClarityFrosted} high={l10n.prefs.backdropClarityClear} onRefused={onRefused} />
          </SettingBlock>
          <SettingBlock name={l10n.prefs.backdropTint} about={l10n.prefs.backdropTintSubtitle} {...defaultOf("backdropTint")}>
            <KnobDial knob="tint" setting="backdropTint" value={knobs.tint} low={l10n.prefs.backdropTintNone} high={l10n.prefs.backdropTintFull} onRefused={onRefused} />
          </SettingBlock>
        </>
      )}
    </SettingGroup>
  );
}

/** One glass dial in twenty steps between its two ends. The glass follows the knob as it moves; the value is written when it is let go. */
function KnobDial(props: { knob: "clarity" | "tint"; setting: "backdropClarity" | "backdropTint"; value: number; low: string; high: string; onRefused: (reason: string | null) => void }) {
  const { knob, setting, onRefused } = props;
  // The value the knob was last moved to, until it is written; null while it rests.
  const live = useRef<number | null>(null);
  const commit = () => {
    if (live.current === null) return;
    const value = live.current;
    live.current = null;
    onRefused(null);
    // The dragged value shows until the written one is read back, so the glass does not flick to the old value between.
    setSetting(setting, value)
      .catch((e: Error) => onRefused(e.message))
      .finally(() => endPreview(knob));
  };
  return (
    <span className={styles.dial} onPointerUp={commit} onKeyUp={commit} data-knob={knob}>
      <span className={styles.end}>{props.low}</span>
      <span className={styles.track}>
        <Slider
          label={l10n.prefs.backdropPercent(Math.round(props.value * 100))}
          step={0.05}
          value={props.value}
          data-dial={knob}
          onChange={(v) => {
            live.current = v;
            previewKnob(knob, v);
          }}
        />
      </span>
      <span className={styles.end}>{props.high}</span>
    </span>
  );
}

/** One theme to pick. The tile wears its own theme, so it shows that theme's colours; Default shows light beside dark. [preview] replaces the swatch. */
function ThemeTile(props: { theme?: string; tile?: string; label: string; sublabel: string; picked: boolean; split?: boolean; preview?: ReactNode; onPick: () => void }) {
  const swatch = (theme: string | undefined, extra?: string): ReactNode => (
    <span className={extra ? `${styles.swatch} ${extra}` : styles.swatch} data-theme={theme}>
      <span className={styles.line} />
      <span className={styles.accent} />
    </span>
  );
  return (
    <button
      className={styles.theme}
      role="radio"
      aria-checked={props.picked}
      data-theme-tile={props.tile === undefined ? (props.theme ?? "default") : undefined}
      data-backdrop-tile={props.tile}
      onClick={props.onPick}
    >
      {props.preview ? (
        props.preview
      ) : props.split ? (
        <span className={styles.split}>
          {swatch("light", styles.half)}
          {swatch("carbon", styles.half)}
        </span>
      ) : (
        swatch(props.theme)
      )}
      <span className={styles.name}>
        <span>
          {props.label}
          <span className={styles.sublabel}>{props.sublabel}</span>
        </span>
        {props.picked && <Check size={13} />}
      </span>
    </button>
  );
}
