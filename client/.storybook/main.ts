// Storybook builds the renderer's components with the renderer's own Vite
// pieces from bundles.mjs (the icon-pack redirect, React, the file-type
// marks and the CSS module names), so a story draws what the app draws.
// Stories sit beside their components and only Storybook bundles them:
// build.mjs starts from index.html, which never imports one.
import type { StorybookConfig } from "@storybook/react-vite";
import { mergeConfig } from "vite";

import { renderer } from "../bundles.mjs";

const config: StorybookConfig = {
  stories: ["../src/renderer/**/*.stories.tsx"],
  addons: ["@storybook/addon-a11y"],
  framework: { name: "@storybook/react-vite", options: {} },
  core: { disableTelemetry: true },
  viteFinal: (config) => mergeConfig(config, { plugins: renderer.plugins, css: renderer.css }),
};

export default config;
