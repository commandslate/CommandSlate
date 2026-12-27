import { useEffect, useState } from "react";

import { PHONE_PATHS } from "../../../shared/phone.ts";
import { phoneWords as t } from "../../l10n.ts";
import { NotDone, post } from "../_lib/client.ts";
import { Notice } from "./Notice.tsx";
import styles from "./Pairing.module.scss";

const POLL_MS = 1_500;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function wordsOf(error: unknown): string {
  const refused = error instanceof NotDone ? error.refused : "offline";
  if (refused === "refused") return t.pairRefused;
  if (refused === "tooMany") return t.pairTooMany;
  return refused === "offline" ? t.offline : t.pairClosed;
}

/** A code works once, so it is shown to the server once per scan, whatever React does with the component. */
const begun = new Map<string, Promise<{ claim: string; digits: string }>>();

/** One code's pairing: the digits to compare with the computer's, until the operator answers there. */
export function Pairing(props: { code: string; onPaired: () => void }) {
  const { code, onPaired } = props;
  const [digits, setDigits] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let over = false;
    const pair = async () => {
      const asking = begun.get(code) ?? post<{ claim: string; digits: string }>(PHONE_PATHS.begin, { code });
      begun.set(code, asking);
      const { claim, digits } = await asking;
      if (over) return;
      setDigits(digits);
      while (!over) {
        const said = await post<{ state: "waiting" | "paired" }>(PHONE_PATHS.wait, { claim }).catch((error: unknown) => {
          // A dropped connection is waited out: the claim still stands.
          if (error instanceof NotDone && error.refused === "offline") return null;
          throw error;
        });
        if (said?.state === "paired") return onPaired();
        await wait(POLL_MS);
      }
    };
    pair().catch((error: unknown) => !over && setFailed(wordsOf(error)));
    return () => {
      over = true;
    };
    // The parent makes a new handler each render; one pairing is one run.
  }, [code]);

  if (failed) return <Notice title={t.pairTitle} words={failed} mark="pair-failed" />;
  if (!digits) return <Notice title={t.pairTitle} words={t.pairing} mark="pairing" />;
  return (
    <Notice title={t.pairTitle} words={t.pairWaiting} mark="pair-compare">
      <span className={styles.digits} role="img" aria-label={`${digits.slice(0, 3)} ${digits.slice(3)}`} data-digits={digits}>
        {[...digits].map((digit, at) => (
          <span key={at} aria-hidden>
            {digit}
          </span>
        ))}
      </span>
      <p>{t.pairCompare}</p>
    </Notice>
  );
}
