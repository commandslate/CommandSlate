import { useState } from "react";

/** A dialog's work: runs it, closes on success, and keeps a refusal on screen. */
export function useAttempt(onClose: () => void) {
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = (work: () => Promise<unknown>) => {
    setBusy(true);
    setRefused(null);
    work().then(onClose, (e: Error) => (setRefused(e.message), setBusy(false)));
  };
  return { refused, busy, attempt };
}
