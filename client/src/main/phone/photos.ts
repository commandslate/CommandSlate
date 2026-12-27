// Pictures a paired phone sends with a message. The phone gives only the
// bytes: this names the file, keeps it in the app's own folder and hands the
// phone an id, so a phone never names a path on this computer.
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The largest picture taken, in bytes. */
export const MAX_PHOTO = 6 * 1024 * 1024;
/** The most pictures on one message. */
export const MAX_PHOTOS = 4;
/** Pictures one phone can have waiting to be sent; the oldest gives way. */
const MAX_HELD = 12;
/** A queued message names its file until its turn comes, so files outlive this run. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The file ending for [bytes]: a JPEG or a PNG by its first bytes, whatever the phone called it; null for anything else. */
function kindOf(bytes: Buffer): "jpg" | "png" | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  return null;
}

export class PhonePhotos {
  private readonly dir: string;
  private readonly now: () => number;
  /** Each picture not yet sent, by its id: whose it is and where. */
  private readonly held = new Map<string, { phone: string; path: string }>();

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  /** Keeps the picture [data] (base64) for [phone]; its id, or null when it is no JPEG or PNG or is too large. */
  keep(phone: string, data: string): string | null {
    const bytes = Buffer.from(data, "base64");
    const kind = kindOf(bytes);
    if (!kind || bytes.length > MAX_PHOTO) return null;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.sweep();
    const mine = [...this.held].filter(([, one]) => one.phone === phone);
    for (const [id, one] of mine.slice(0, Math.max(0, mine.length - MAX_HELD + 1))) {
      this.held.delete(id);
      rmSync(one.path, { force: true });
    }
    const id = randomBytes(16).toString("hex");
    const path = join(this.dir, `phone-${id}.${kind}`);
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
    this.held.set(id, { phone, path });
    return id;
  }

  /** The files behind [ids], each one [phone] itself sent and has not used; null when any is not. They are then spent. */
  take(phone: string, ids: readonly string[]): string[] | null {
    const found = ids.map((id) => this.held.get(id));
    if (found.some((one) => !one || one.phone !== phone)) return null;
    for (const id of ids) this.held.delete(id);
    return found.map((one) => one!.path);
  }

  /** Deletes the files older than a queued message could still need. */
  private sweep(): void {
    for (const name of readdirSync(this.dir)) {
      if (!/^phone-[0-9a-f]{32}\.(jpg|png)$/.test(name)) continue;
      const path = join(this.dir, name);
      try {
        if (this.now() - statSync(path).mtimeMs > KEPT_MS) rmSync(path, { force: true });
      } catch {
        // Gone already.
      }
    }
  }
}
