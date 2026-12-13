// A file's icon and tint by its name, so a tree or a row of tabs reads at a
// glance. An exact name wins over an extension, and a two-part extension
// (`.d.ts`) over the last part. The tints are the theme's semantic hues.
import {
  Bolt,
  Braces,
  Coffee,
  Container,
  Cpu,
  Database,
  File,
  FileCode,
  FileImage,
  FileText,
  Gem,
  GitBranch,
  Hammer,
  Hash,
  KeyRound,
  Moon,
  NotebookText,
  Package,
  Presentation,
  Scale,
  Settings,
  SlidersHorizontal,
  Table,
  Terminal,
  type LucideIcon,
} from "lucide-react";

type FileTint = "accent" | "info" | "success" | "warning" | "danger" | "neutral";
type FileIcon = { icon: LucideIcon; tint: FileTint };

const spec = (icon: LucideIcon, tint: FileTint): FileIcon => ({ icon, tint });
const FALLBACK = spec(File, "neutral");

const BY_NAME: Record<string, FileIcon> = {
  makefile: spec(Hammer, "warning"),
  "cmakelists.txt": spec(Hammer, "warning"),
  ".gitignore": spec(GitBranch, "danger"),
  ".gitattributes": spec(GitBranch, "danger"),
  ".gitmodules": spec(GitBranch, "danger"),
  license: spec(Scale, "warning"),
  "license.md": spec(Scale, "warning"),
  "license.txt": spec(Scale, "warning"),
  copying: spec(Scale, "warning"),
  readme: spec(NotebookText, "info"),
  "readme.md": spec(NotebookText, "info"),
  "readme.txt": spec(NotebookText, "info"),
  "package.json": spec(Package, "danger"),
  "package-lock.json": spec(Package, "danger"),
  "tsconfig.json": spec(Settings, "info"),
  "pubspec.yaml": spec(FileCode, "info"),
  "pubspec.lock": spec(FileCode, "info"),
  dockerfile: spec(Container, "info"),
};

const code = (tint: FileTint) => spec(FileCode, tint);
const BY_EXTENSION: Record<string, FileIcon> = {
  cs: spec(Hash, "accent"),
  js: code("warning"),
  mjs: code("warning"),
  cjs: code("warning"),
  jsx: code("info"),
  ts: code("info"),
  tsx: code("info"),
  "d.ts": code("info"),
  vue: code("success"),
  astro: code("accent"),
  dart: code("info"),
  py: code("warning"),
  rs: spec(Settings, "warning"),
  go: code("info"),
  rb: spec(Gem, "danger"),
  php: code("accent"),
  java: spec(Coffee, "warning"),
  kt: code("accent"),
  kts: code("accent"),
  swift: spec(Bolt, "warning"),
  c: spec(Cpu, "info"),
  h: spec(Cpu, "info"),
  cpp: spec(Cpu, "accent"),
  cc: spec(Cpu, "accent"),
  hpp: spec(Cpu, "accent"),
  sh: spec(Terminal, "success"),
  bash: spec(Terminal, "success"),
  zsh: spec(Terminal, "success"),
  sql: spec(Database, "warning"),
  lua: spec(Moon, "info"),
  json: spec(Braces, "warning"),
  yaml: spec(Braces, "danger"),
  yml: spec(Braces, "danger"),
  toml: spec(SlidersHorizontal, "neutral"),
  ini: spec(SlidersHorizontal, "neutral"),
  xml: code("danger"),
  html: code("warning"),
  htm: code("warning"),
  css: code("info"),
  scss: code("danger"),
  sass: code("danger"),
  less: code("accent"),
  md: spec(FileText, "info"),
  mdx: spec(FileText, "info"),
  markdown: spec(FileText, "info"),
  pdf: spec(FileText, "danger"),
  doc: spec(FileText, "info"),
  docx: spec(FileText, "info"),
  txt: spec(FileText, "neutral"),
  log: spec(FileText, "neutral"),
  csv: spec(Table, "success"),
  tsv: spec(Table, "success"),
  xls: spec(Table, "success"),
  xlsx: spec(Table, "success"),
  ppt: spec(Presentation, "warning"),
  pptx: spec(Presentation, "warning"),
  png: spec(FileImage, "success"),
  jpg: spec(FileImage, "success"),
  jpeg: spec(FileImage, "success"),
  gif: spec(FileImage, "success"),
  svg: spec(FileImage, "success"),
  webp: spec(FileImage, "success"),
  ico: spec(FileImage, "success"),
};

export function fileIconFor(name: string): FileIcon {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (lower.startsWith(".env")) return spec(KeyRound, "warning");
  if (lower.startsWith("dockerfile")) return BY_NAME.dockerfile!;
  const parts = lower.split(".");
  if (parts.length < 2) return FALLBACK;
  return BY_EXTENSION[parts.slice(-2).join(".")] ?? BY_EXTENSION[parts.at(-1)!] ?? FALLBACK;
}
