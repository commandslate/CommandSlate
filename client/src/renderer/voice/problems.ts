// Why dictation cannot run or a take failed, worded per OS, with the fix the
// mic's popover offers. Pure, so each wording is tested.
import { l10n } from "../l10n.ts";

const v = l10n.voice;

/**
 * The action that fixes a problem: start again (which downloads a missing
 * model), the steps to install the runtime, the OS's sound or privacy
 * settings for a mic that will not open, or a plain retry.
 */
export type DictationFix = "downloadModel" | "installRuntime" | "soundSettings" | "privacySettings" | "retry";

export type DictationProblem = { message: string; fix: DictationFix };

/** The script that stages the runtime in a checkout. */
const fetchScript = (os: string) => (os === "win32" ? "tool/fetch_whisper.ps1" : "tool/fetch_whisper.sh");

/** A missing runtime: a broken install says reinstall, a checkout names the script. */
export function runtimeMissingReason(os: string, packaged: boolean): string {
  if (os !== "linux" && os !== "darwin" && os !== "win32") return v.runtimeUnsupported(os);
  return packaged ? v.runtimeMissingInstalled : v.runtimeMissingCheckout(fetchScript(os));
}

/** The popover's how-to for a missing runtime, with the command to copy in a checkout. */
export function installSteps(os: string, packaged: boolean): { text: string; command?: string } {
  if (!packaged) {
    const command = os === "win32" ? "powershell -ExecutionPolicy Bypass -File tool\\fetch_whisper.ps1" : "tool/fetch_whisper.sh";
    return { text: os === "win32" ? v.installStepsCheckoutPs1 : v.installStepsCheckoutSh, command };
  }
  if (os === "darwin") return { text: v.installStepsMac };
  if (os === "win32") return { text: v.installStepsWindows };
  return { text: v.installStepsLinux };
}

/** Why the mic would not open. Only macOS and Windows gate it behind a permission. */
export function micProblem(os: string, denied: boolean, why?: string): DictationProblem {
  if (denied && os === "darwin") return { message: v.micDeniedMac, fix: "privacySettings" };
  if (denied && os === "win32") return { message: v.micDeniedWindows, fix: "privacySettings" };
  return { message: why ? v.couldNotOpenMicWhy(why) : v.couldNotOpenMic, fix: "soundSettings" };
}
