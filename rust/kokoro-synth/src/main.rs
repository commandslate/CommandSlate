//! kokoro-synth: CommandSlate's neural TTS sidecar, for Kokoro voices and,
//! with `--piper`, Piper voices (see piper.rs). Both phonemise with misaki-rs,
//! so neither path carries espeak-ng.
//!
//! One warm process per (model, voice, speed) config, speaking this protocol:
//!
//!  - argv: --model <model.onnx> --voice <voice.bin> [--speed <f32>] [--gb]
//!    (Piper: --piper --model <voice.onnx> [--config <json>] [--speed] [--speaker])
//!  - stdin: one JSON object per line: {"text": "..."}. Utterances are
//!    strictly serialized by the caller (the next line is not written until
//!    the previous utterance's end frame has been read).
//!  - stdout (binary): per utterance, a sequence of frames
//!    [u32 little-endian payload length][payload], where the payload is raw
//!    16-bit signed little-endian mono PCM at 24000 Hz (a Piper voice: its
//!    config's rate, which READY names). A zero-length frame terminates the
//!    utterance - including failed ones, so the reader always regains framing.
//!  - stderr (text lines): "READY" (Piper: "READY rate=<hz>") once the model
//!    is loaded and the first stdin line may be written;
//!    "SPOKE infer_ms=<n> samples=<n>" after each
//!    utterance; anything else is a diagnostic for the app log.
//!
//! Inference is whole-utterance (Kokoro's ONNX graph emits the full waveform
//! in one run), so the caller keeps utterances sentence-sized for latency -
//! exactly what TtsCleaner.toSentences already feeds speak().
//!
//! `--g2p-check` is a diagnostic mode: reads words on stdin, prints their
//! phonemization one per line, and never touches the model. Used to curate
//! the lexicon; harmless to leave in.

use std::io::{BufRead, Write};
use std::time::Instant;

use misaki_rs::{Language, G2P};
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;

mod lexicon;
mod piper;

/// Phoneme-character -> Kokoro input id, from the model's own tokenizer.json
/// (embedded verbatim; 115 entries, `$` = 0 is pad/BOS/EOS).
fn load_vocab() -> std::collections::HashMap<char, i64> {
    let tokenizer: serde_json::Value = serde_json::from_str(include_str!("tokenizer.json")).expect("embedded tokenizer.json");
    tokenizer["model"]["vocab"].as_object().expect("tokenizer vocab").iter().filter_map(|(k, v)| Some((k.chars().next()?, v.as_i64()?))).collect()
}

fn build_g2p(gb: bool) -> G2P {
    let mut g2p = G2P::new(if gb { Language::EnglishGB } else { Language::EnglishUS });
    // The CommandSlate lexicon sits in FRONT of dictionary lookup (golds are
    // checked first): without espeak-ng there is no OOV fallback, and misaki
    // spells unknown words out letter by letter. See lexicon.rs.
    for (word, ipa) in lexicon::COMMANDSLATE_LEXICON {
        g2p.lexicon.golds.insert((*word).to_string(), misaki_rs::lexicon::PhonemeEntry::Simple((*ipa).to_string()));
    }
    g2p
}

/// Map a misaki phoneme string to Kokoro input ids, BOS/EOS-wrapped.
/// U+200D joiners (misaki writes diphthongs with them) and any character the
/// vocab lacks are skipped - dropping an unknown mark is better than failing
/// the utterance.
fn phonemes_to_ids(phonemes: &str, vocab: &std::collections::HashMap<char, i64>) -> Vec<i64> {
    let mut ids = Vec::with_capacity(phonemes.chars().count() + 2);
    ids.push(0);
    for c in phonemes.chars() {
        if c == '\u{200d}' {
            continue;
        }
        if let Some(&id) = vocab.get(&c) {
            ids.push(id);
        }
    }
    ids.push(0);
    ids
}

fn main() {
    let args: Vec<String> = std::env::args().collect();

    if args.iter().any(|a| a == "--g2p-check") {
        g2p_check(args.iter().any(|a| a == "--gb"), args.iter().any(|a| a == "--piper"));
        return;
    }

    let arg = |flag: &str| -> Option<String> { args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned() };
    let model_path = arg("--model").unwrap_or_else(|| usage());
    let speed: f32 = arg("--speed").and_then(|s| s.parse::<f32>().ok()).unwrap_or(1.0).clamp(0.5, 2.0);

    if args.iter().any(|a| a == "--piper") {
        let config_path = arg("--config").unwrap_or_else(|| format!("{model_path}.json"));
        let speaker = arg("--speaker").and_then(|s| s.parse::<i64>().ok());
        piper::run(&model_path, &config_path, speed, speaker);
        return;
    }

    let voice_path = arg("--voice").unwrap_or_else(|| usage());
    let gb = args.iter().any(|a| a == "--gb");

    let vocab = load_vocab();
    let g2p = build_g2p(gb);

    let voice = match std::fs::read(&voice_path) {
        Ok(v) => {
            if v.len() < 256 * 4 {
                die(&format!("voice file too small ({} bytes): {voice_path}", v.len()))
            }
            v
        }
        Err(e) => die(&format!("cannot read voice {voice_path}: {e}")),
    };

    let t = Instant::now();
    let mut session = match load_session(&model_path) {
        Ok(s) => s,
        Err(e) => die(&format!("cannot load model {model_path}: {e}")),
    };
    // The community fp32 export names its inputs input_ids/style/speed with
    // output "waveform"; other exports use tokens/style/speed -> "audio".
    // Resolve from the graph so either works.
    let tokens_name = if session.inputs().iter().any(|i| i.name() == "input_ids") { "input_ids".to_string() } else { "tokens".to_string() };
    eprintln!("model loaded in {}ms", t.elapsed().as_millis());
    eprintln!("READY");

    serve(|text| speak_one(text, &g2p, &vocab, &mut session, &tokens_name, &voice, speed));
}

/// The stdin/stdout loop both engines share: one JSON line in, one framed
/// utterance out, an end frame after every utterance, failed ones included.
fn serve(mut speak: impl FnMut(&str) -> Result<(u128, usize), String>) {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break, // stdin closed: exit cleanly
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let text = match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(v) => v["text"].as_str().unwrap_or_default().to_string(),
            Err(e) => {
                eprintln!("bad input line ignored: {e}");
                continue;
            }
        };
        match speak(&text) {
            Ok((infer_ms, samples)) => {
                if end_frame(&mut stdout).is_err() {
                    return; // stdout gone: the app killed us
                }
                eprintln!("SPOKE infer_ms={infer_ms} samples={samples}");
            }
            Err(e) => {
                // The utterance failed but the process is still healthy:
                // terminate the frame stream so the reader stays in sync and
                // let the caller decide whether to keep using us.
                let _ = end_frame(&mut stdout);
                eprintln!("utterance failed: {e}");
            }
        }
    }
}

fn load_session(model_path: &str) -> Result<Session, String> {
    Session::builder()
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?
        .with_intra_threads(4)
        .map_err(|e| e.to_string())?
        .commit_from_file(model_path)
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
fn speak_one(
    text: &str,
    g2p: &G2P,
    vocab: &std::collections::HashMap<char, i64>,
    session: &mut Session,
    tokens_name: &str,
    voice: &[u8],
    speed: f32,
) -> Result<(u128, usize), String> {
    let (phonemes, _) = g2p.g2p(text).map_err(|e| format!("g2p: {e:?}"))?;
    let ids = phonemes_to_ids(&phonemes, vocab);
    if ids.len() <= 2 {
        return Ok((0, 0)); // nothing speakable (e.g. all-symbol input)
    }

    // Style vector: one 256-float row per input length, row = min(len, 509).
    let token_len = ids.len() - 2;
    let row = token_len.min(509).min(voice.len() / (256 * 4) - 1);
    let off = row * 256 * 4;
    let style: Vec<f32> = voice[off..off + 256 * 4].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();

    let n = ids.len();
    let tokens_t = Tensor::from_array(([1usize, n], ids)).map_err(|e| e.to_string())?;
    let style_t = Tensor::from_array(([1usize, 256], style)).map_err(|e| e.to_string())?;
    let speed_t = Tensor::from_array(([1usize], vec![speed])).map_err(|e| e.to_string())?;

    let t = Instant::now();
    let outputs = session
        .run(ort::inputs![
            tokens_name => tokens_t,
            "style" => style_t,
            "speed" => speed_t,
        ])
        .map_err(|e| format!("inference: {e}"))?;
    let infer_ms = t.elapsed().as_millis();

    let (_, audio) = outputs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;

    write_pcm(audio, 1.0, 4800)?; // 200ms per frame at 24 kHz
    Ok((infer_ms, audio.len()))
}

/// f32 samples times [gain], clamped to s16le, streamed in device-buffer-sized
/// frames so the sink can start playing while later frames are still crossing
/// the pipe.
fn write_pcm(audio: &[f32], gain: f32, frame_samples: usize) -> Result<(), String> {
    let mut stdout = std::io::stdout().lock();
    let mut buf = Vec::with_capacity(frame_samples * 2);
    for chunk in audio.chunks(frame_samples) {
        buf.clear();
        for s in chunk {
            buf.extend_from_slice(&(((s * gain).clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
        }
        write_frame(&mut stdout, &buf).map_err(|e| format!("stdout: {e}"))?;
    }
    Ok(())
}

fn write_frame(out: &mut impl Write, payload: &[u8]) -> std::io::Result<()> {
    out.write_all(&(payload.len() as u32).to_le_bytes())?;
    out.write_all(payload)?;
    out.flush()
}

fn end_frame(out: &mut impl Write) -> std::io::Result<()> {
    write_frame(out, &[])
}

/// Diagnostic: phonemize words/lines from stdin, one result line each, so the
/// lexicon can be curated against exactly what the shipped G2P produces.
/// With `--piper`, the last column is the espeak-style string a Piper voice is fed.
fn g2p_check(gb: bool, piper: bool) {
    let g2p = build_g2p(gb);
    let vocab = load_vocab();
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if piper {
            match piper::phonemize(&g2p, line) {
                Ok(phonemes) => println!("{line}\t{phonemes}"),
                Err(e) => println!("{line}\tERROR {e}"),
            }
            continue;
        }
        match g2p.g2p(line) {
            Ok((phonemes, _)) => {
                let ids = phonemes_to_ids(&phonemes, &vocab);
                println!("{line}\t{phonemes}\t{}", ids.len() - 2);
            }
            Err(e) => println!("{line}\tERROR {e:?}"),
        }
    }
}

fn usage() -> ! {
    eprintln!(
        "usage: kokoro-synth --model <model.onnx> --voice <voice.bin> [--speed <f32>] [--gb]\n\
         \x20      kokoro-synth --piper --model <voice.onnx> [--config <voice.onnx.json>] [--speed <f32>] [--speaker <n>]\n\
         \x20      kokoro-synth --g2p-check [--gb] [--piper]"
    );
    std::process::exit(2);
}

fn die(msg: &str) -> ! {
    eprintln!("{msg}");
    std::process::exit(1);
}
