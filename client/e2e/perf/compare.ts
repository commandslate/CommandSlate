// `npm run perf:compare -- <before> <after>`: two measurement runs, by their
// labels (folders under e2e/.out/perf) or the paths of their report.json.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { compare, type Run } from "./report.ts";

const out = resolve(import.meta.dirname, "..", ".out", "perf");
const read = (name: string): Run => {
  const file = existsSync(name) ? name : join(out, name, "report.json");
  return JSON.parse(readFileSync(file, "utf8")) as Run;
};

const [before, after] = process.argv.slice(2);
if (!before || !after) {
  console.error("usage: npm run perf:compare -- <before> <after>");
  process.exit(2);
}
console.log(compare(read(before), read(after)));
