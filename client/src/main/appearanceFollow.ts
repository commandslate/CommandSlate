// Which appearance the OS's own menus, dialogs and title bars should draw
// in: the app's theme, not the system's. Each window's page says whether its
// deck is dark (`Bridge.nativeAppearance`); the window in front decides,
// since a menu pops in the window it was asked from. Kept free of Electron
// so it can be tested; `appearance.ts` wires it to `nativeTheme`.

export type ThemeSource = "light" | "dark";

export type AppearanceFollow = {
  /** Window [id]'s page says its deck is [dark]; [inFront] when it is focused or no app window is. */
  report(id: number, dark: unknown, inFront: boolean): void;
  /** Window [id] came to the front: its deck's appearance, if it has said one. */
  focus(id: number): void;
  /** Window [id] closed. */
  closed(id: number): void;
};

/** Tracks each window's deck and calls [apply] whenever the appearance to draw in changes. */
export function appearanceFollow(apply: (source: ThemeSource) => void): AppearanceFollow {
  const byWindow = new Map<number, ThemeSource>();
  let applied: ThemeSource | null = null;
  const use = (source: ThemeSource | undefined) => {
    if (!source || source === applied) return;
    applied = source;
    apply(source);
  };
  return {
    report(id, dark, inFront) {
      // Sent from a page, so anything but a boolean is ignored.
      if (typeof dark !== "boolean") return;
      const source = dark ? "dark" : "light";
      byWindow.set(id, source);
      if (inFront) use(source);
    },
    focus: (id) => use(byWindow.get(id)),
    closed: (id) => void byWindow.delete(id),
  };
}
