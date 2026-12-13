// The language the window shows: the one picked in Settings > Appearance, else
// the system's when the app has it, else English.
import { useEffect } from "react";

import { useSetting } from "./settings.ts";

/** The languages l10n.ts has strings for. */
const APP_LANGUAGES = ["en"] as const;
type AppLanguage = (typeof APP_LANGUAGES)[number];

const known = (code: string): AppLanguage | undefined => APP_LANGUAGES.find((l) => l === code);

/** [chosen] when the app has it, else the [system] locale's language when it does, else English. */
function appLanguage(chosen: string, system: string): AppLanguage {
  return known(chosen) ?? known(system.split(/[-_]/)[0]!.toLowerCase()) ?? "en";
}

/** Keeps the document's `lang` on the resolved language, so spelling, hyphenation and screen readers follow it. */
export function useAppLanguage(): AppLanguage {
  const chosen = useSetting("language");
  const language = appLanguage(chosen, navigator.language);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return language;
}
