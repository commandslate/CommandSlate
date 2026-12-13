// The OS's own menus, dialogs and title bar draw in the app's theme, not the
// system's: this tells main whether the window's deck is dark, at first and
// whenever it changes (`main/appearance.ts` sets `nativeTheme.themeSource`).
import { useEffect } from "react";

export function useNativeAppearance(dark: boolean): void {
  useEffect(() => {
    window.commandslate.nativeAppearance(dark);
  }, [dark]);
}
