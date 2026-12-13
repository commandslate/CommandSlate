// What a story imports to stand in for the engine: a typed `parameters`
// helper, the seed and update calls for the store, and bridge events.
import type { BridgeMock } from "./bridge.ts";
import type { StoreSeed } from "./store.ts";

export { emitBridgeEvent, SAMPLE_MACHINE, SAMPLE_STATUS, type AskHandler, type BridgeMock } from "./bridge.ts";
export { updateStore, type StoreSeed } from "./store.ts";

/** The parameters the preview reads before each story. */
export type MockParameters = { store?: StoreSeed; bridge?: BridgeMock };

/** Types a story's mocks; spread it into `parameters` beside anything else. */
export const mocked = (parameters: MockParameters): MockParameters => parameters;
