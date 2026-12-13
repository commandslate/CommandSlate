# protocol

`engine-wire.schema.json` is the one description of the session wire that
cs-engine (`rust/engine/`) and the desktop client (`client/`)
speak. It holds:

- `x-constants`: the protocol version, frame types and sizes.
- `x-capabilities`: what a `welcome` can advertise.
- `x-error-codes`: values of an `error` reply's `code`.
- `x-requests` and `x-replies`: each control message's `type` and fields.

`node tool/gen_engine_wire.mjs` writes the names into
`rust/engine/src/wire.rs` and `client/src/engine/wire.ts` (with field types in
TypeScript). Edit the schema, regenerate, and commit all three together;
`--check` exits 1 on a stale copy.

The byte layout of frames is not in the schema; `rust/engine/src/frame.rs`
is its reference.
