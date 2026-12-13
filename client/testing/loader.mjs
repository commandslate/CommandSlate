// Module hooks for `npm test`: the app's TypeScript goes through esbuild (Node
// strips types itself, but not JSX or a constructor's parameter properties),
// a stylesheet imports as its class names, each the name itself, and Vite's
// `import.meta.glob` finds no files.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { transformSync } from "esbuild";

export function load(url, context, next) {
  const typed = url.endsWith(".tsx") || url.endsWith(".ts");
  if (typed && url.startsWith("file:") && !url.includes("/node_modules/")) {
    const file = fileURLToPath(url);
    const loader = url.endsWith(".tsx") ? "tsx" : "ts";
    const source = readFileSync(file, "utf8").replace(/import\.meta\.glob(<[^>(]*>)?\(/g, "((..._) => ({}))(");
    const out = transformSync(source, { loader, jsx: "automatic", format: "esm", sourcefile: file, sourcemap: "inline" });
    return { format: "module", source: out.code, shortCircuit: true };
  }
  if (url.endsWith(".scss") || url.endsWith(".css")) {
    return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
  }
  return next(url, context);
}
