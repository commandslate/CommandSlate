// A QR code's modules for a short text (ISO/IEC 18004: byte mode, error
// correction level M, versions 1 to 15, which hold up to 412 bytes).

/** Per version from 1: check bytes in each block, and how many blocks. */
const CHECK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];

// GF(256) over x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

/** The [count] Reed-Solomon check bytes of [data]. */
function checkBytes(data: Uint8Array, count: number): Uint8Array {
  // The generator, its leading 1 left out: the product of (x - 2^i).
  let gen = new Uint8Array([1]);
  for (let i = 0; i < count; i++) {
    const next = new Uint8Array(gen.length + 1);
    gen.forEach((c, at) => {
      next[at]! ^= c;
      next[at + 1]! ^= times(c, EXP[i]!);
    });
    gen = next;
  }
  const rest = new Uint8Array(count);
  for (const byte of data) {
    const lead = byte ^ rest[0]!;
    rest.copyWithin(0, 1);
    rest[count - 1] = 0;
    for (let i = 0; i < count; i++) rest[i]! ^= times(gen[i + 1]!, lead);
  }
  return rest;
}

/** Where the alignment patterns' centres are, along each axis. */
function alignment(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const rest = Array.from({ length: count - 1 }, (_, i) => version * 4 + 10 - i * step);
  return [6, ...rest.reverse()];
}

/** How many bytes a version's data and check bytes take together. */
function capacity(version: number): number {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
    if (version >= 7) bits -= 36;
  }
  return bits >> 3;
}

/** [data] with its header, padding and check bytes, interleaved as the symbol holds them. */
function codewords(data: Uint8Array, version: number): Uint8Array {
  const total = capacity(version);
  const blocks = BLOCKS[version - 1]!;
  const check = CHECK[version - 1]!;
  const room = total - blocks * check;
  const out = new Uint8Array(room);
  let bit = 0;
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--, bit++) out[bit >> 3]! |= ((value >> i) & 1) << (7 - (bit & 7));
  };
  put(0b0100, 4);
  put(data.length, version < 10 ? 8 : 16);
  for (const byte of data) put(byte, 8);
  // The end mark is zeros, which are there already.
  for (let at = Math.ceil(Math.min(bit + 4, room * 8) / 8), pad = 0xec; at < room; at++, pad ^= 0xec ^ 0x11) out[at] = pad;

  // The first blocks are a byte shorter when it does not divide evenly.
  const short = blocks - (room % blocks);
  const size = Math.floor(room / blocks);
  const parts: { data: Uint8Array; check: Uint8Array }[] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const length = size + (i < short ? 0 : 1);
    const part = out.subarray(at, at + length);
    parts.push({ data: part, check: checkBytes(part, check) });
    at += length;
  }
  const woven: number[] = [];
  for (let i = 0; i <= size; i++) for (const p of parts) if (i < p.data.length) woven.push(p.data[i]!);
  for (let i = 0; i < check; i++) for (const p of parts) woven.push(p.check[i]!);
  return Uint8Array.from(woven);
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a symbol is to read, by the standard's four rules; the lowest mask wins. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  let dark = 0;
  const lines = [m, m.map((_, x) => m.map((row) => row[x]!))];
  for (const line of lines.flat()) {
    let run = 0;
    line.forEach((on, i) => {
      run = i > 0 && on === line[i - 1] ? run + 1 : 1;
      if (run === 5) score += 3;
      else if (run > 5) score++;
    });
    const words = line.map((on) => (on ? "1" : "0")).join("");
    for (let i = 0; i + 11 <= n; i++) if (words.startsWith("10111010000", i) || words.startsWith("00001011101", i)) score += 40;
  }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (m[y]![x]) dark++;
      if (x > 0 && y > 0 && m[y]![x] === m[y]![x - 1] && m[y]![x] === m[y - 1]![x] && m[y]![x] === m[y - 1]![x - 1]) score += 3;
    }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** [text] as rows of modules, dark ones true, with no quiet zone; null when it is too long. */
export function qrModules(text: string): boolean[][] | null {
  const data = new TextEncoder().encode(text);
  const version = CHECK.findIndex((check, i) => capacity(i + 1) - check * BLOCKS[i]! >= data.length + (i + 1 < 10 ? 2 : 3)) + 1;
  if (version === 0) return null;
  const n = version * 4 + 17;
  const modules = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  /** The modules that are not data: patterns and the two notes on format and version. */
  const fixed = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    modules[y]![x] = on;
    fixed[y]![x] = true;
  };

  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]] as const)
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
  const centres = alignment(version);
  const end = centres.length - 1;
  centres.forEach((cy, i) =>
    centres.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === end) || (i === end && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }),
  );
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const [a, b] = [n - 11 + (i % 3), Math.floor(i / 3)];
      set(a, b, ((bits >> i) & 1) === 1);
      set(b, a, ((bits >> i) & 1) === 1);
    }
  }
  const format = (mask: number) => {
    // Level M is 00.
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const on = (i: number) => ((bits >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, on(i));
    set(8, 7, on(6));
    set(8, 8, on(7));
    set(7, 8, on(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, on(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, on(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, on(i));
    set(8, n - 8, true);
  };
  format(0);

  const words = codewords(data, version);
  let bit = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) {
      const y = ((right + 1) & 2) === 0 ? n - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (fixed[y]![x]) continue;
        modules[y]![x] = bit < words.length * 8 && ((words[bit >> 3]! >> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
    }
  }

  const flip = (mask: number) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y]![x] && MASKS[mask]!(x, y)) modules[y]![x] = !modules[y]![x];
  };
  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const score = penalty(modules);
    if (score < least) [best, least] = [mask, score];
    flip(mask);
  }
  flip(best);
  format(best);
  return modules;
}
