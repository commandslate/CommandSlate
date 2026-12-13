// The store and the voice modules read `window.commandslate` once, as they
// load, so the preview imports this before anything from src/renderer.
import { fakeBridge } from "./bridge.ts";

window.commandslate = fakeBridge;
