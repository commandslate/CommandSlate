import type { Checkout, ThreadLanding } from "../../engine/wire.ts";

/**
 * The base [checkout]'s branch landed in, as a branch name ("main"), when
 * its thread's row has a landing read in that checkout; null while its work
 * has not landed. The checkout's own base names it, else where it landed.
 */
export function landedInto(landings: readonly ThreadLanding[] | undefined, checkout: Pick<Checkout, "path" | "base">): string | null {
  const landing = landings?.find((l) => l.dir === checkout.path);
  if (!landing) return null;
  return (checkout.base || landing.in).replace(/^refs\/heads\//, "").replace(/^origin\//, "");
}

/**
 * Whether the diff dialog hides a checkout's files behind "Merged into":
 * its branch landed, nothing new is uncommitted on it, the scope is not
 * uncommitted alone, and the operator has not asked to see them anyway.
 */
export function hidesLandedFiles(into: string | null, dirty: number, scope: string, shownAnyway: boolean): boolean {
  return into !== null && dirty === 0 && scope !== "uncommitted" && !shownAnyway;
}
