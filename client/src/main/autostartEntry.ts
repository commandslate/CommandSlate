// The launcher file a Linux desktop runs at sign-in (`loginItem.ts` writes
// it): where it goes and what it says. Kept apart from Electron so it can be
// tested.
import { homedir } from "node:os";
import { join } from "node:path";

/** The launcher the desktop runs at sign-in: `<config>/autostart/<name>.desktop`. */
export function autostartFile(name: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const config = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(config, "autostart", `${name}.desktop`);
}

/** One argument of a launcher's Exec line: quoted, with what the Desktop Entry spec reserves escaped. */
export function execWord(word: string): string {
  return `"${word.replace(/[\\"`$]/g, (c) => `\\${c}`).replace(/%/g, "%%")}"`;
}

/** The autostart launcher's text for [executable], shown in the desktop's list as [title]. */
export function autostartEntry(title: string, executable: string): string {
  return ["[Desktop Entry]", "Type=Application", `Name=${title}`, `Exec=${execWord(executable)}`, "Terminal=false", "X-GNOME-Autostart-enabled=true", ""].join("\n");
}
