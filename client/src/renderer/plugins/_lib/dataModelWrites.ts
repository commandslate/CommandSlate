// A2UI's DataModel (@a2ui/web_core 0.18.0) writes a path in place: the objects
// along it are mutated, and so are the values earlier signals handed out. A
// component bound to an object then compares its old value (already changed)
// with the new one, finds them equal, and never redraws: a Canvas's `send`
// bound to /chart missed a write to /chart/range, and a write two levels under
// any bound object was lost every time. Copying the containers along the path
// before each write leaves every value handed out as it was. The cost is one
// shallow copy per level of the path written.
import { DataModel } from "@a2ui/web_core/v1_0";

type Container = Record<string, unknown> | unknown[];

const isContainer = (v: unknown): v is Container => typeof v === "object" && v !== null;
const copyOf = (v: Container): Container => (Array.isArray(v) ? v.slice() : { ...v });

/** Segments of a JSON pointer, unescaped, as DataModel reads them (its own write then checks them). */
function segmentsOf(path: string): string[] {
  return path
    .split("/")
    .filter((s) => s.length > 0)
    .map((s) => s.replace(/~([01])/g, (_, g: string) => (g === "1" ? "/" : "~")));
}

/** Replaces [model]'s root and each own container on [path]'s way to its last segment with a copy. */
export function copyPathContainers(model: { data: unknown }, path: string): void {
  const segments = segmentsOf(path);
  if (segments.length === 0 || !isContainer(model.data)) return;
  model.data = copyOf(model.data);
  let current = model.data as Record<string, unknown>;
  for (const segment of segments.slice(0, -1)) {
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return;
    const next = current[segment];
    if (!isContainer(next)) return;
    current[segment] = copyOf(next);
    current = current[segment] as Record<string, unknown>;
  }
}

const PATCHED = Symbol.for("commandslate.dataModelCopyOnWrite");

/** Makes every DataModel copy the containers on a path before it writes there. Idempotent. */
export function installCopyOnWrite(): void {
  const proto = DataModel.prototype as unknown as Record<PropertyKey, unknown> & {
    set: (this: { data: unknown }, path: string, ...rest: unknown[]) => unknown;
  };
  if (proto[PATCHED]) return;
  const write = proto.set;
  proto.set = function (this: { data: unknown }, path: string, ...rest: unknown[]) {
    if (typeof path === "string") copyPathContainers(this, path);
    return write.call(this, path, ...rest);
  };
  proto[PATCHED] = true;
}
