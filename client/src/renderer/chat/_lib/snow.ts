// Cross section of a narrow ledge. Lengths are in scene units, time in seconds.
export const span = 800;
export const cell = 2;
const radius = 9; // cells

interface Grain {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

export class Snow {
  private readonly capacity = Array.from({ length: span / cell }, (_, i) => {
    const ripple = 2 * Math.sin(i / 23) + 1.4 * Math.sin(i / 8) + 0.6 * Math.sin(i / 3);
    return (7 + ripple + Math.random() * 0.8) * Math.min(1, (i + 1) / 9, (span / cell - i) / 9);
  });
  readonly depth = this.capacity.slice();
  readonly flakes: Grain[] = [];
  grains: Grain[] = [];
  private contact: { index: number; time: number } | null = null;

  startFall(height: number) {
    const count = Math.ceil(height / 8);
    this.flakes.length = Math.min(count, this.flakes.length);
    while (this.flakes.length < count) {
      const radius = 0.6 + Math.random() * 1.45;
      this.flakes.push({
        x: Math.random() * span, y: Math.random() * height, radius,
        vx: Math.random() * 20 - 10, vy: 32 + radius * 34,
      });
    }
  }

  private fall(height: number) {
    for (const f of this.flakes) {
      f.y -= f.vy / 120;
      f.x = (span + f.x + (f.vx + 14 * Math.sin(f.y / 37 + f.radius * 8)) / 120) % span;
      const i = Math.floor(f.x / cell);
      if (f.y > this.depth[i] + f.radius) continue;
      // Spread the landing over nearby cells, up to the ledge's capacity.
      for (let j = Math.max(0, i - 5); j <= Math.min(this.depth.length - 1, i + 5); j++) {
        if (this.depth[j] >= this.capacity[j] || (this.contact && Math.abs(j - this.contact.index) <= radius)) continue;
        this.depth[j] += Math.min(this.capacity[j] - this.depth[j], f.radius * (1 - Math.abs(i - j) / 6));
      }
      f.y = height;
      f.x = Math.random() * span;
    }
  }

  release() {
    this.contact = null;
  }

  brush(x: number, time: number) {
    const index = Math.floor(Math.max(0, Math.min(span, x)) / cell);
    const previous = this.contact;
    if (previous?.index === index) return;
    this.contact = { index, time };
    if (!previous) {
      // The first press parts the snow on both sides of the finger.
      for (let i = index - radius; i <= index + radius; i++) {
        this.push(i, i < index ? index - radius - 1 : index + radius + 1, 100);
      }
      return;
    }
    const distance = index - previous.index;
    const direction = Math.sign(distance);
    const speed = Math.min(1500, Math.abs(distance) * cell * 1000 / Math.max(1, time - previous.time));
    // Sweep every crossed cell so sparse pointer samples never skip snow.
    for (let i = previous.index + direction; i !== index + direction; i += direction) {
      const edge = i + direction * radius;
      this.push(edge, edge + direction, speed);
    }
  }

  private push(i: number, front: number, speed: number) {
    const amount = this.depth[i];
    if (!amount) return;
    this.depth[i] = 0;
    const direction = Math.sign(front - i);
    // Slow pressure builds a bank. Faster impacts throw more of it off the ledge.
    let loose = amount;
    let packed = amount * Math.max(0, 0.86 - speed / 1500);
    for (let n = 0; n < 12 && packed > 0; n++) {
      const j = front + direction * n;
      if (j < 0 || j >= this.depth.length) break;
      const transfer = Math.min(packed, Math.max(0, 22 - n * 1.4 - this.depth[j]));
      this.depth[j] += transfer;
      packed -= transfer;
      loose -= transfer;
    }
    // Each clump carries a share of the displaced cross-sectional area.
    const count = Math.ceil(loose / 5);
    for (let k = 0; k < count; k++) {
      this.grains.push({
        x: (i + Math.random()) * cell,
        y: Math.random() * amount,
        vx: direction * (speed * 0.24 + 20) * Math.random(),
        vy: (70 + speed * 0.13) * Math.random(),
        radius: Math.sqrt(loose * cell / (count * Math.PI)),
      });
    }
  }

  // Fixed 1/120 s steps. Slopes steeper than the angle of repose shed snow
  // downhill, except where the brush is still holding the bank back.
  step(height = 0) {
    if (height) this.fall(height);
    let sliding = false;
    for (let i = 1; i < this.depth.length; i++) {
      const slope = this.depth[i] - this.depth[i - 1];
      const excess = Math.abs(slope) - cell * 0.85;
      if (excess < 0.02) continue;
      const target = slope > 0 ? i - 1 : i;
      if (this.contact && Math.abs(target - this.contact.index) <= radius) continue;
      const flow = Math.sign(slope) * excess * 0.24;
      this.depth[i] -= flow;
      this.depth[i - 1] += flow;
      sliding = true;
    }
    for (const grain of this.grains) {
      grain.vy -= 980 / 120;
      grain.vx *= 0.987;
      grain.x += grain.vx / 120;
      grain.y += grain.vy / 120;
    }
    this.grains = this.grains.filter((grain) => grain.y > -36);
    return sliding || this.grains.length > 0 || height > 0;
  }
}
