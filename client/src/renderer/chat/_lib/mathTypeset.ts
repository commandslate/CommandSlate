// KaTeX and its stylesheet, a chunk of their own: Markdown.tsx fetches them
// the first time a block holds math, so a chat without any never loads them.
import "katex/dist/katex.min.css";
import rehypeKatex from "rehype-katex";
import type { PluggableList } from "unified";

// A formula KaTeX cannot read shows its source in the error colour rather than failing the reply.
export const REHYPE_MATH: PluggableList = [[rehypeKatex, { throwOnError: false, strict: "ignore", output: "htmlAndMathml" }]];
