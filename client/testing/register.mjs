// Loaded before every test file (`node --import`): see loader.mjs.
import { registerHooks } from "node:module";

import { load } from "./loader.mjs";

registerHooks({ load });
