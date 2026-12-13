# Bundled Kokoro TTS sidecar

Read-aloud offers [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M)
voices - read-aloud's neural TTS - when the `kokoro-synth` sidecar is
present. This folder is where a checkout stages it; the binary is **not
committed** (see `.gitignore`).

## How the sidecar gets here

- **Dev builds stage it.** `npm run dev` and `npm run build` in `client/`
  run `tool/build_kokoro_synth.sh` (`.ps1` on Windows) through
  `client/bundles.mjs`. cargo's own cache makes every run after the first a
  no-op.
- **Packaging stages it as required.** `tool/package_react_macos.sh` and
  `tool/package_react_linux.sh` run the script with `--required`, then copy
  the binary into the app's `resources/kokoro/`.

Without `--required`, no cargo, a cargo failure or
`COMMANDSLATE_SKIP_KOKORO_BUILD=1` only warns (naming the fix and the
opt-out) and exits 0: the build never fails over the sidecar, and the app
falls back to the OS voice, or reports read-aloud unavailable where the
platform has none. `--required` turns those same conditions into errors and
ignores the opt-out, so a release never ships without Kokoro.

To build it by hand:

```sh
bash tool/build_kokoro_synth.sh     # pwsh tool/build_kokoro_synth.ps1
```

That builds `rust/kokoro-synth` (needs a Rust toolchain) and copies the
binary into this folder. Without `--required` it builds the `dev-release`
cargo profile (release minus fat LTO, so a source change relinks in
seconds); with it, the fat-LTO `release` profile that ships. A no-op run
skips the espeak licence guard's `cargo tree` while `Cargo.toml` and
`Cargo.lock` are unchanged since it last passed, and leaves the staged
binary alone when it already matches. `--required` always runs the guard.

The binary is built for the **host architecture only**. A wrong-arch
sidecar is reported at spawn time, not left as an obscure error. It is
self-contained: misaki-rs G2P and ONNX Runtime (1.22 line) are statically
linked, so nothing else ships beside it.

The model is never bundled: the ~330MB fp32 `model.onnx` and each voice's
`.bin` style vector are downloaded on the operator's action (Settings >
Voice) into `<data root>/kokoro-tts/`. With the sidecar present but no model
downloaded, Kokoro is unavailable and read-aloud uses the operating system's
own voice, or reports itself unavailable where the platform has none.

## Piper voices

The same sidecar runs Piper voices with `--piper --model <voice.onnx>`
(the `.onnx.json` beside it gives the phoneme map and sample rate). Each
voice is its own model, downloaded on the operator's action into
`<data root>/piper-tts/voices/` from `rhasspy/piper-voices` at a pinned
revision; the catalog is `client/src/shared/piperVoices.ts`. misaki-rs
phonemises for Piper too, rewritten into espeak's spelling
(`rust/kokoro-synth/src/piper.rs`), so Piper brings no espeak-ng with it.
Check a sentence with `echo "..." | kokoro-synth --g2p-check --piper [--gb]`.

## Licensing

The Kokoro path contains **no espeak-ng and no GPL code**: misaki-rs is built
with `default-features = false`, which excludes its espeak fallback entirely
(asserted in `rust/kokoro-synth/Cargo.toml`; verify with `cargo tree`).

Kokoro-82M is Apache-2.0. Its training data includes the Koniwa corpus
(CC BY 3.0) and the SIWIS corpus (CC BY 4.0), both of which require the
attribution CommandSlate shows wherever a Kokoro voice is offered or in use.
The voice registry and licence evidence live in
`client/src/shared/kokoroVoices.ts`.

## Overrides and lookup

- `KOKORO_SYNTH_PATH` - path to a `kokoro-synth` binary (or its folder).
- `KOKORO_MODEL` - path to a Kokoro `model.onnx` to use instead of the
  downloaded one.

`client/src/main/voice/paths.ts` looks in this order, and the not-found log
prints the list:

1. `KOKORO_SYNTH_PATH`, a binary or a folder holding one
2. the app's `resources/kokoro/`
3. in a checkout, `assets/kokoro/` and
   `rust/kokoro-synth/target/{dev-release,release,debug}`
4. otherwise Kokoro is unavailable and read-aloud falls back to the OS voice,
   or reports itself unavailable where the platform has none
