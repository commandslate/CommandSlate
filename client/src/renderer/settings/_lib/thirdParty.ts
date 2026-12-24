/**
 * What the desktop client ships, as Settings > About credits it: the
 * runtime, the npm packages bundled into dist/ (package.json's
 * `dependencies`), the fonts and marks under ui/, and the resources
 * electron-builder.config.mjs copies in (the engine, the
 * read-aloud sidecar and the dictation runtime). The full texts are `THIRD_PARTY_LICENCES.md`, shipped in the app's resources.
 */
export interface Component {
  name: string;
  licence: string;
  version?: string;
  /** The upstream copyright line, verbatim; absent for a distribution grant. */
  copyright?: string;
}

export const THIRD_PARTY_LICENCES_FILE = "THIRD_PARTY_LICENCES.md";

export const COMPONENTS: Component[] = [
  {
    name: "Electron (with Chromium and Node.js)",
    licence: "MIT (Chromium and Node.js under their own notices, in the app's LICENSES.chromium.html)",
    version: "45.8.2",
    copyright: "Copyright (c) Electron contributors",
  },
  { name: "React and React DOM", licence: "MIT", version: "19.3.1", copyright: "Copyright (c) Meta Platforms, Inc. and affiliates." },
  { name: "electron-updater", licence: "MIT", version: "6.8.11", copyright: "Copyright (c) 2015 Loopline Systems" },
  { name: "Effect", licence: "MIT", version: "4.2.2", copyright: "Copyright (c) 2023 Effectful Technologies Inc" },
  { name: "xterm.js (@xterm/xterm, @xterm/addon-fit)", licence: "MIT", version: "6.0.0", copyright: "Copyright (c) 2017-2019, The xterm.js authors" },
  { name: "A2UI (@a2ui/react, @a2ui/web_core)", licence: "Apache-2.0", version: "0.17.1, 0.18.0" },
  { name: "react-markdown", licence: "MIT", version: "10.1.0", copyright: "Copyright (c) Espen Hovlandsdal" },
  {
    name: "remark-gfm, rehype-highlight, lowlight and hast-util-to-jsx-runtime",
    licence: "MIT",
    copyright: "Copyright (c) Titus Wormer",
  },
  { name: "highlight.js", licence: "BSD-3-Clause", version: "11.11.2", copyright: "Copyright (c) 2006, Ivan Sagalaev." },
  { name: "Lucide (lucide-react)", licence: "ISC", version: "1.96.0", copyright: "Copyright (c) 2026 Lucide Icons and Contributors" },
  { name: "Zod", licence: "MIT", version: "3.25.76", copyright: "Copyright (c) 2025 Colin McDonnell" },
  { name: "Phosphor Icons", licence: "MIT", copyright: "Copyright (c) 2020-2021 Phosphor Icons" },
  // The licence beside the font in ui/icons/fonts.
  { name: "Material Icons", licence: "CC-BY-4.0", copyright: "Google LLC" },
  { name: "Material Icon Theme", licence: "MIT", copyright: "Copyright (c) 2025 Material Extensions" },
  { name: "Lobe Icons", licence: "MIT", copyright: "Copyright (c) 2023 LobeHub" },
  { name: "gitoxide (gix)", licence: "MIT OR Apache-2.0", version: "0.91.0", copyright: "Copyright (c) Sebastian Thiel and the gitoxide contributors" },
  { name: "ONNX Runtime", licence: "MIT", copyright: "Copyright (c) Microsoft Corporation" },
  { name: "misaki-rs", licence: "MIT", version: "0.3.0", copyright: "Copyright (c) misaki-rs contributors" },
  { name: "ort", licence: "MIT OR Apache-2.0", version: "2.0.0-rc.12", copyright: "Copyright (c) pyke.io" },
  { name: "Kokoro-82M", licence: "Apache-2.0", version: "v1.0 (community ONNX export, fp32)", copyright: "Copyright (c) hexgrad" },
  { name: "whisper.cpp", licence: "MIT", copyright: "Copyright (c) 2023-2024 The ggml authors" },
];
