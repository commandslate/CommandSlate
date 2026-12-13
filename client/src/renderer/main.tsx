// The entry point. In a browser tab this puts the web bridge where every module
// expects the preload's, and only then loads the app. The app is a dynamic
// import ON PURPOSE: the bundler runs shared chunks before an entry's own
// code, so a module that reads `window.commandslate` as it loads would run
// before a bridge set up here if the app were imported statically.
import "./bridgeSetup.ts";

void import("./startApp.tsx");
