// One phone pairing: a single-use code in a link (the QR code), then six
// digits on both screens, then the operator's yes on this computer.
//
// The code is spent by the first phone that shows it. Someone who got it
// first (a photo of the screen) makes the operator's own phone say it is
// used, and shows digits here that are on nobody's screen beside it.
import { randomInt } from "node:crypto";

import { newSecret, sameSecret } from "../gateway/security.ts";

/** How long a code works, and its pairing may take. */
export const PAIRING_MS = 5 * 60 * 1000;
/** Wrong codes an open pairing takes before it closes. */
export const MAX_WRONG = 5;

/** How long an answered phone has to hear of it. */
const COLLECT_MS = 30_000;

type Asking = { id: string; claim: string; digits: string; device: string; user?: string; answer: "waiting" | "approved" | "refused" };
type Open = { code: string; expiresAt: number; wrong: number; asking?: Asking };

export type Begun = { claim: string; digits: string; expiresAt: number };

export class PhonePairing {
  private open: Open | null = null;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The pairing under way, unless it has run out. */
  private current(): Open | null {
    if (this.open && this.now() >= this.open.expiresAt) this.open = null;
    return this.open;
  }

  /** Opens pairing with a fresh code; one already open is over. */
  start(): string {
    this.open = { code: newSecret(), expiresAt: this.now() + PAIRING_MS, wrong: 0 };
    return this.open.code;
  }

  close(): void {
    this.open = null;
  }

  /** A phone shows [code]: spends it, and gives that phone its claim and the digits to show. Null when it is not good. */
  begin(code: unknown, device: string, user?: string): Begun | null {
    const open = this.current();
    if (!open || open.asking) return null;
    if (typeof code !== "string" || !sameSecret(code, open.code)) {
      if (++open.wrong >= MAX_WRONG) this.open = null;
      return null;
    }
    const digits = String(randomInt(0, 1_000_000)).padStart(6, "0");
    open.asking = { id: newSecret().slice(0, 16), claim: newSecret(), digits, device, ...(user ? { user } : {}), answer: "waiting" };
    return { claim: open.asking.claim, digits, expiresAt: open.expiresAt };
  }

  /** The operator's answer to the phone asking as [id]; false when that is not the one asking now. */
  answer(id: string, approve: boolean): boolean {
    const asking = this.current()?.asking;
    if (!asking || asking.id !== id || asking.answer !== "waiting") return false;
    asking.answer = approve ? "approved" : "refused";
    // A yes in the last second still reaches the phone, which asks every other one.
    this.open!.expiresAt = Math.max(this.open!.expiresAt, this.now() + COLLECT_MS);
    return true;
  }

  /**
   * How the pairing [claim] holds stands. An approved or refused one is told
   * once and is over, so an approval makes one key and no more.
   */
  collect(claim: unknown): { state: "waiting" } | { state: "refused" } | { state: "approved"; device: string } | { state: "gone" } {
    const asking = this.current()?.asking;
    if (!asking || typeof claim !== "string" || !sameSecret(claim, asking.claim)) return { state: "gone" };
    if (asking.answer === "waiting") return { state: "waiting" };
    this.open = null;
    return asking.answer === "approved" ? { state: "approved", device: asking.device } : { state: "refused" };
  }

  /** What Settings shows: the code until a phone uses it, then the phone until it is answered. */
  view(): { code?: string; expiresAt: number; request?: { id: string; digits: string; device: string; user?: string } } | null {
    const open = this.current();
    if (!open) return null;
    const { asking, expiresAt } = open;
    if (!asking) return { code: open.code, expiresAt };
    if (asking.answer !== "waiting") return null;
    return { expiresAt, request: { id: asking.id, digits: asking.digits, device: asking.device, ...(asking.user ? { user: asking.user } : {}) } };
  }
}
