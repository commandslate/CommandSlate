// The demo repo every website still is taken on: orrery, a small TypeScript
// library that finds the launch window between two planets, with its tests.
// The hero's agent draws the 2026 Earth to Mars window from it as a mission
// map; the other stills add to it, test it and review it.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PROJECT = "orrery";

export const FILES: Record<string, string> = {
  "README.md": "# orrery\n\nLaunch windows for mission control: where the planets are on a day, and when to leave one for another. A small TypeScript library and its tests.\n\n```sh\nnode --test\n```\n",
  "package.json": JSON.stringify({ name: "orrery", version: "0.3.0", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
  "src/planets.ts": `export type Planet = { name: string; orbitAu: number; periodDays: number; longitudeDeg: number };

/** The moment each planet's longitudeDeg is given for (J2000). */
export const EPOCH = new Date("2000-01-01T12:00:00Z");

/** Circular orbits in one plane: close enough to plan by, not to fly by. */
export const PLANETS: Record<string, Planet> = {
  mercury: { name: "Mercury", orbitAu: 0.387, periodDays: 87.97, longitudeDeg: 252.25 },
  venus: { name: "Venus", orbitAu: 0.723, periodDays: 224.7, longitudeDeg: 181.98 },
  earth: { name: "Earth", orbitAu: 1, periodDays: 365.26, longitudeDeg: 100.46 },
  mars: { name: "Mars", orbitAu: 1.524, periodDays: 686.98, longitudeDeg: 355.45 },
  jupiter: { name: "Jupiter", orbitAu: 5.203, periodDays: 4332.59, longitudeDeg: 34.4 },
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far round its orbit a planet is at a moment, in degrees from 0 up to 360. */
export function longitudeAt(planet: Planet, at: Date): number {
  const days = (at.getTime() - EPOCH.getTime()) / DAY_MS;
  return (((planet.longitudeDeg + (360 * days) / planet.periodDays) % 360) + 360) % 360;
}

/** Where a planet is at a moment, in AU from the Sun. */
export function positionAt(planet: Planet, at: Date): { x: number; y: number } {
  const angle = (longitudeAt(planet, at) * Math.PI) / 180;
  return { x: planet.orbitAu * Math.cos(angle), y: planet.orbitAu * Math.sin(angle) };
}
`,
  "src/transfer.ts": `import { longitudeAt, type Planet } from "./planets.ts";

export type Transfer = { from: Planet; to: Planet; depart: Date; arrive: Date };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The days a Hohmann transfer takes: half an orbit of the ellipse that touches both planets' orbits. */
export function transferDays(from: Planet, to: Planet): number {
  const semiMajorAu = (from.orbitAu + to.orbitAu) / 2;
  return (365.26 * Math.sqrt(semiMajorAu ** 3)) / 2;
}

/** How far ahead of \`from\` the planet \`to\` has to be on launch day, in degrees from -180 up to 180. */
export function leadAngle(from: Planet, to: Planet): number {
  const lead = 180 - (360 * transferDays(from, to)) / to.periodDays;
  return ((((lead + 180) % 360) + 360) % 360) - 180;
}

/** The next launch window after a moment: the first day \`to\` is the right angle ahead of \`from\`. */
export function nextWindow(from: Planet, to: Planet, after: Date): Transfer {
  const dailyDrift = Math.abs(360 / from.periodDays - 360 / to.periodDays);
  const depart = new Date(after);
  depart.setUTCHours(0, 0, 0, 0);
  for (;;) {
    depart.setTime(depart.getTime() + DAY_MS);
    const ahead = longitudeAt(to, depart) - longitudeAt(from, depart);
    const off = ((((ahead - leadAngle(from, to) + 180) % 360) + 360) % 360) - 180;
    if (Math.abs(off) <= dailyDrift / 2) break;
  }
  return { from, to, depart, arrive: new Date(depart.getTime() + Math.round(transferDays(from, to)) * DAY_MS) };
}
`,
  "src/format.ts": `import type { Transfer } from "./transfer.ts";

const day = (at: Date) => at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "Earth to Mars: leave 16 Nov 2026, arrive 2 Aug 2027" */
export function describeTransfer(transfer: Transfer): string {
  return \`\${transfer.from.name} to \${transfer.to.name}: leave \${day(transfer.depart)}, arrive \${day(transfer.arrive)}\`;
}
`,
  "test/transfer.test.ts": `import { test } from "node:test";
import assert from "node:assert/strict";
import { PLANETS } from "../src/planets.ts";
import { nextWindow, transferDays } from "../src/transfer.ts";

const { earth, mars } = PLANETS;

test("transferDays is about 259 days from Earth to Mars", () => {
  assert.equal(Math.round(transferDays(earth, mars)), 259);
});

test("nextWindow finds the 2026 window to Mars", () => {
  const window = nextWindow(earth, mars, new Date("2026-01-01T00:00:00Z"));
  assert.equal(window.depart.toISOString().slice(0, 10), "2026-11-16");
  assert.equal(window.arrive.toISOString().slice(0, 10), "2027-08-02");
});
`,
};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

/**
 * Writes [files] into the new repo at [repo] and makes its first commit, to cut worktrees from.
 * The repo gets its own author, which its worktrees share: the agents' commits in the graph are
 * Orrery's, not whoever runs the stills.
 */
export function seed(repo: string, files: Record<string, string>, message: string): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, "config", "user.name", "Orrery");
  git(repo, "config", "user.email", "dev@orrery.invalid");
  git(repo, "add", ".");
  git(repo, "commit", "-m", message);
}

/** The traffic lights macOS draws over the window's top left, where `trafficLightPosition` puts them: 14pt lamps 23pt apart, lit as a focused window's. */
export const LIGHTS = `<div data-stills-lights style="position:fixed;left:20px;top:13px;display:flex;gap:9px;z-index:2147483647;pointer-events:none">${[
  ["#ff9f95", "#e1685b", "#cf5545"],
  ["#ffde61", "#f3c22d", "#e0ab00"],
  ["#9aec75", "#62be2e", "#4ea71f"],
]
  .map(([top, mid, rim]) => `<i style="width:14px;height:14px;border-radius:50%;background:radial-gradient(circle at 50% 30%,${top},${mid} 60%);box-shadow:inset 0 0 0 0.5px ${rim}"></i>`)
  .join("")}</div>`;
