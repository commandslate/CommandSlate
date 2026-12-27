// The phones paired with this computer, and what phone access needs across
// runs, in `<data>/phone/phones.json` (0600). A phone's key is never kept:
// only its SHA-256, so the file gives nobody a way in.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { readJson, writePrivateAtomic } from "../environmentsStore.ts";
import { newSecret, sameSecret } from "../gateway/security.ts";

/** A phone not used for this long pairs again. */
export const PHONE_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** How stale a phone's last use may be on disk: a write per ask would be one per tap. */
const TOUCH_MS = 10 * 60 * 1000;

export type StoredPhone = { id: string; name: string; keyHash: string; pairedAt: number; lastUsedAt: number };
/** The one Tailscale Serve entry this app made: its HTTPS port and the address it proxies to. */
export type ServeEntry = { httpsPort: number; target: string };

type Disk = { on: boolean; port: number; serve?: ServeEntry; preview?: ServeEntry; previewPort: number; lan: boolean; lanPort: number; phones: StoredPhone[] };

const hashOf = (key: string): string => createHash("sha256").update(key).digest("hex");
const isPort = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 65536;

export class PhonesStore {
  private readonly dir: string;
  private readonly path: string;
  private readonly now: () => number;
  private disk: Disk;
  /** Each phone's last use as this run knows it, ahead of what is on disk. */
  private readonly used = new Map<string, number>();

  constructor(dataDir: string, now: () => number = Date.now) {
    this.dir = join(dataDir, "phone");
    this.path = join(this.dir, "phones.json");
    this.now = now;
    const read = (readJson(this.path) ?? {}) as Partial<Disk>;
    const phones = Array.isArray(read.phones) ? read.phones : [];
    this.disk = {
      on: read.on === true,
      port: isPort(read.port) ? read.port : 0,
      ...(isPort(read.serve?.httpsPort) && typeof read.serve.target === "string" ? { serve: { httpsPort: read.serve.httpsPort, target: read.serve.target } } : {}),
      ...(isPort(read.preview?.httpsPort) && typeof read.preview.target === "string" ? { preview: { httpsPort: read.preview.httpsPort, target: read.preview.target } } : {}),
      previewPort: isPort(read.previewPort) ? read.previewPort : 0,
      lan: read.lan === true,
      lanPort: isPort(read.lanPort) ? read.lanPort : 0,
      phones: phones.filter((p) => typeof p?.id === "string" && typeof p.name === "string" && /^[0-9a-f]{64}$/.test(p.keyHash) && Number.isFinite(p.pairedAt) && Number.isFinite(p.lastUsedAt)),
    };
  }

  private save(change: Partial<Disk>): void {
    const next = { ...this.disk, ...change };
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writePrivateAtomic(this.path, JSON.stringify(next, null, 2));
    this.disk = next;
  }

  get on(): boolean {
    return this.disk.on;
  }
  setOn(on: boolean): void {
    if (on !== this.disk.on) this.save({ on });
  }

  /** The loopback port the last run used, so the Serve entry still points at it; 0 for none yet. */
  get port(): number {
    return this.disk.port;
  }
  setPort(port: number): void {
    if (port !== this.disk.port) this.save({ port });
  }

  get serve(): ServeEntry | undefined {
    return this.disk.serve;
  }
  setServe(serve: ServeEntry | undefined): void {
    this.save({ serve });
  }

  /** The Serve entry for web apps a phone tries, made the first time one is asked for. */
  get preview(): ServeEntry | undefined {
    return this.disk.preview;
  }
  setPreview(preview: ServeEntry | undefined): void {
    this.save({ preview });
  }
  get previewPort(): number {
    return this.disk.previewPort;
  }
  setPreviewPort(previewPort: number): void {
    if (previewPort !== this.disk.previewPort) this.save({ previewPort });
  }

  /** The operator's switch for phones on the local network. Off until they turn it on. */
  get lan(): boolean {
    return this.disk.lan;
  }
  setLan(lan: boolean): void {
    if (lan !== this.disk.lan) this.save({ lan });
  }

  /** The port the last run listened on for them, which each paired phone remembers; 0 for none yet. */
  get lanPort(): number {
    return this.disk.lanPort;
  }
  setLanPort(lanPort: number): void {
    if (lanPort !== this.disk.lanPort) this.save({ lanPort });
  }

  private lastUsed(phone: StoredPhone): number {
    return Math.max(phone.lastUsedAt, this.used.get(phone.id) ?? 0);
  }
  private idle(phone: StoredPhone): boolean {
    return this.now() - this.lastUsed(phone) > PHONE_IDLE_MS;
  }

  /** The phones that may still sign in, the last used first. */
  list(): StoredPhone[] {
    return this.disk.phones
      .filter((p) => !this.idle(p))
      .map((p) => ({ ...p, lastUsedAt: this.lastUsed(p) }))
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  /** Forgets the phones unused for too long, and says which. */
  dropIdle(): string[] {
    const gone = this.disk.phones.filter((p) => this.idle(p)).map((p) => p.id);
    if (gone.length > 0) this.save({ phones: this.disk.phones.filter((p) => !gone.includes(p.id)) });
    return gone;
  }

  /** Pairs a phone: its cookie's value, which exists nowhere else once handed over. */
  add(name: string): { id: string; cookie: string } {
    const id = newSecret().slice(0, 16);
    const key = newSecret();
    const now = this.now();
    this.save({ phones: [...this.disk.phones, { id, name, keyHash: hashOf(key), pairedAt: now, lastUsedAt: now }] });
    return { id, cookie: `${id}.${key}` };
  }

  /** The phone [cookie] signs in, its use noted; null for an unknown, revoked or long unused one. */
  signIn(cookie: string | undefined): StoredPhone | null {
    const [id, key, ...rest] = (cookie ?? "").split(".");
    const phone = this.disk.phones.find((p) => p.id === id);
    if (!phone || !key || rest.length > 0 || !sameSecret(hashOf(key), phone.keyHash) || this.idle(phone)) return null;
    const now = this.now();
    this.used.set(phone.id, now);
    if (now - phone.lastUsedAt > TOUCH_MS) this.save({ phones: this.disk.phones.map((p) => (p.id === phone.id ? { ...p, lastUsedAt: now } : p)) });
    return phone;
  }

  has(id: string): boolean {
    return this.disk.phones.some((p) => p.id === id);
  }

  revoke(id: string): boolean {
    if (!this.has(id)) return false;
    this.save({ phones: this.disk.phones.filter((p) => p.id !== id) });
    return true;
  }
}
