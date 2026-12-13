// Structural sharing for what the engine sends again and again. A working
// chat is reread every few hundred milliseconds and every reread is new
// objects, so without this every memo below misses and the whole timeline
// renders again on each one, which is what makes typing lag while an agent
// works. `steady` hands back [prev]'s own objects wherever [next] says the
// same thing, and [prev] itself when nothing at all changed.

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** The `id` an array element is matched by, so a list that gains a head still lines up. */
const idOf = (v: unknown): string | undefined => (isPlain(v) && typeof v.id === "string" ? v.id : undefined);

/** [next], with each part equal to [prev]'s the same part replaced by [prev]'s. */
export function steady<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (Array.isArray(prev) && Array.isArray(next)) return steadyArray(prev, next) as T;
  if (prev instanceof Set && next instanceof Set) return (sameSet(prev, next) ? prev : next) as T;
  if (isPlain(prev) && isPlain(next)) return steadyObject(prev, next) as T;
  return next;
}

function steadyArray(prev: unknown[], next: unknown[]): unknown[] {
  // Elements with ids are matched by id; the rest by position. Most rereads
  // line up by position (the same list, a little longer), so the ids are
  // only indexed once one does not.
  let byId: Map<string, unknown> | undefined;
  const byIdOf = (id: string): unknown => {
    if (!byId) {
      byId = new Map();
      for (const p of prev) {
        const pid = idOf(p);
        if (pid !== undefined) byId.set(pid, p);
      }
    }
    return byId.has(id) ? byId.get(id) : undefined;
  };
  let same = prev.length === next.length;
  // Every element [next]'s own: [next] itself, so what is kept by it carries on.
  let own = true;
  const out = next.map((n, i) => {
    if (n === prev[i]) return n;
    const id = idOf(n);
    const here = prev[i];
    // An id [prev] never had is new: nothing of another element's is its own.
    const was = id === undefined ? here : idOf(here) === id ? here : byIdOf(id);
    const kept = steady(was, n);
    if (kept !== prev[i]) same = false;
    if (kept !== n) own = false;
    return kept;
  });
  return same ? prev : own ? next : out;
}

function steadyObject(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(prev).length;
  let own = true;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const kept = steady(prev[key], next[key]);
    if (kept !== prev[key] || !(key in prev)) same = false;
    if (kept !== next[key]) own = false;
    out[key] = kept;
  }
  return same ? prev : own ? next : out;
}

function sameSet(a: ReadonlySet<unknown>, b: ReadonlySet<unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}
