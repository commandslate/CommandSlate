//! The CommandSlate lexicon: pronunciations for the vocabulary this app
//! actually speaks that misaki's dictionaries miss.
//!
//! Without espeak-ng there is no grapheme fallback: an out-of-dictionary word
//! is spelled out letter by letter ("worktree" becomes W-O-R-K-T-R-E-E),
//! which measured at roughly 1-2 dropped-or-garbled words per director
//! summary. These entries are inserted into misaki's `golds` map, which is
//! consulted before everything else, so they win over any partial match.
//!
//! Values are misaki-style IPA (the same alphabet the embedded dictionaries
//! use: ˈ/ˌ stress before the vowel, ɹ for r, ɚ/ɜ for r-coloured vowels).
//! Spaces are fine - they phonemize as word gaps. Curate with:
//!   echo worktree | kokoro-synth --g2p-check
//! which prints the phonemes actually produced, lexicon applied.

pub const COMMANDSLATE_LEXICON: &[(&str, &str)] = &[
    // The app's own domain nouns.
    ("worktree", "wˈɜɹktɹiː"),
    ("worktrees", "wˈɜɹktɹiːz"),
    ("kokoro", "kˈoʊkəɹˌoʊ"),
    ("misaki", "mɪsˈɑːki"),
    ("commandslate", "kəmˈændslˌeɪt"),
    // Engines and toolchain names summaries mention.
    ("onnxruntime", "ˈɑːnɛks ɹˈʌntaɪm"),
    ("onnx", "ˈɑːnɛks"),
    ("conpty", "kˈɑːn pˈiː tˈiː wˈaɪ"),
    ("xterm", "ˈɛks tˈɜːm"),
    ("pubspec", "pˈʌbspɛk"),
    ("gitlab", "ɡˈɪtlæb"),
    ("github", "ɡˈɪthʌb"),
    ("gitignore", "ɡˈɪt ɪɡnˈoːɹ"),
    ("symlink", "sˈɪmlɪŋk"),
    ("symlinks", "sˈɪmlɪŋks"),
    ("localhost", "lˈoʊkəlhˌoʊst"),
    ("regex", "ɹˈiːdʒɛks"),
    ("websocket", "wˈɛbsɑːkɪt"),
    ("websockets", "wˈɛbsɑːkɪts"),
    ("json", "dʒˈeɪsən"),
    ("yaml", "jˈæməl"),
    ("toml", "tˈɑːməl"),
    ("enum", "ˈiːnʌm"),
    ("enums", "ˈiːnʌmz"),
    ("struct", "stɹˈʌkt"),
    ("structs", "stɹˈʌkts"),
    ("async", "ˈeɪsˌɪŋk"),
    ("stdin", "stˈændɚd ˈɪn"),
    ("stdout", "stˈændɚd ˈaʊt"),
    ("stderr", "stˈændɚd ˈɛɹɚ"),
    ("oauth", "ˈoʊ ˈɔːθ"),
    // Words misaki's dictionaries turned out to miss (verified via
    // --g2p-check: these were spelled out letter by letter without an entry).
    ("quantise", "kwˈɑːntaɪz"),
    ("quantised", "kwˈɑːntaɪzd"),
    ("quantize", "kwˈɑːntaɪz"),
    ("quantized", "kwˈɑːntaɪzd"),
    ("tokenizer", "tˈoʊkənˌaɪzɚ"),
    ("tokeniser", "tˈoʊkənˌaɪzɚ"),
    ("repo", "ɹˈiːpoʊ"),
    ("repos", "ɹˈiːpoʊz"),
    ("rebase", "ɹˈiːbeɪs"),
    ("rebased", "ɹˈiːbeɪst"),
    ("rebasing", "ɹˈiːbeɪsɪŋ"),
    ("linter", "lˈɪntɚ"),
    ("changelog", "tʃˈeɪndʒlɔːɡ"),
    ("frontend", "fɹˈʌntɛnd"),
    ("sidecar", "sˈaɪdkɑːɹ"),
    ("codebase", "kˈoʊdbeɪs"),
    ("readme", "ɹˈiːd mˌiː"),
    ("dropdown", "dɹˈɑːpdaʊn"),
    ("scrollback", "skɹˈoʊlbæk"),
    ("scrollbar", "skɹˈoʊlbɑːɹ"),
    ("plugin", "plˈʌɡɪn"),
    ("plugins", "plˈʌɡɪnz"),
    ("namespace", "nˈeɪmspeɪs"),
    ("namespaces", "nˈeɪmspeɪsᵻz"),
    ("autosave", "ˈɔːtoʊsˌeɪv"),
    ("autoupdate", "ˈɔːtoʊ ʌpdˈeɪt"),
    ("lockfile", "lˈɑːkfaɪl"),
    ("monorepo", "mˈɑːnoʊɹˌiːpoʊ"),
    ("changeset", "tʃˈeɪndʒsɛt"),
    ("changesets", "tʃˈeɪndʒsɛts"),
    ("keybinding", "kˈiːbaɪndɪŋ"),
    ("keybindings", "kˈiːbaɪndɪŋz"),
];
