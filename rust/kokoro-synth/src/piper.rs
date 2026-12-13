//! Piper voices without espeak-ng.
//!
//! A Piper voice is a VITS model trained on espeak-ng's IPA. Upstream Piper
//! phonemises with espeak-ng, which is GPL-3.0; here misaki-rs does it, and
//! its output is rewritten into espeak's spelling: misaki writes diphthongs
//! and affricates as single letters (`A` = eɪ, `ʤ` = dʒ, ...) where espeak
//! writes them out. The rest of the alphabet, stress marks included, is
//! shared. The voice's own `.onnx.json` maps that string to input ids.
//!
//! A voice trained on espeak's `en` (British) is fed misaki's en-GB, one
//! trained on `en-us` its en-US, so the phonemes match what it learned.

use std::collections::HashMap;
use std::time::Instant;

use ort::session::Session;
use ort::value::Tensor;

struct Voice {
    /// Phoneme (one char, or a diphthong cluster in newer voices) -> ids.
    ids: HashMap<String, Vec<i64>>,
    sample_rate: u32,
    noise_scale: f32,
    length_scale: f32,
    noise_w: f32,
    gb: bool,
    speakers: i64,
}

fn read_config(path: &str) -> Result<Voice, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read {path}: {e}"))?;
    let cfg: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("bad config {path}: {e}"))?;
    let ids = cfg["phoneme_id_map"]
        .as_object()
        .ok_or("config has no phoneme_id_map")?
        .iter()
        .map(|(k, v)| {
            let ids = v.as_array().map(|a| a.iter().filter_map(|n| n.as_i64()).collect()).unwrap_or_default();
            (k.clone(), ids)
        })
        .collect::<HashMap<String, Vec<i64>>>();
    for mark in ["^", "_", "$"] {
        if !ids.contains_key(mark) {
            return Err(format!("phoneme_id_map lacks {mark:?}"));
        }
    }
    let inference = &cfg["inference"];
    let num = |v: &serde_json::Value, default: f32| v.as_f64().map(|n| n as f32).unwrap_or(default);
    let espeak = cfg["espeak"]["voice"].as_str().unwrap_or("en-us");
    Ok(Voice {
        ids,
        sample_rate: cfg["audio"]["sample_rate"].as_u64().unwrap_or(22050) as u32,
        noise_scale: num(&inference["noise_scale"], 0.667),
        length_scale: num(&inference["length_scale"], 1.0),
        noise_w: num(&inference["noise_w"], 0.8),
        gb: !espeak.starts_with("en-us"),
        speakers: cfg["num_speakers"].as_i64().unwrap_or(1),
    })
}

/// misaki's phonemes in espeak-ng's spelling.
fn espeak_style(misaki: &str) -> String {
    let mut out = String::with_capacity(misaki.len() + 8);
    for c in misaki.chars() {
        match c {
            '\u{200d}' => {}
            'A' => out.push_str("eɪ"),
            'I' => out.push_str("aɪ"),
            'W' => out.push_str("aʊ"),
            'Y' => out.push_str("ɔɪ"),
            'O' => out.push_str("oʊ"),
            'Q' => out.push_str("əʊ"),
            'ʤ' => out.push_str("dʒ"),
            'ʧ' => out.push_str("tʃ"),
            'ᵊ' => out.push('ə'),
            // misaki's US flap.
            'T' => out.push('ɾ'),
            _ => out.push(c),
        }
    }
    out
}

const CLAUSE_MARKS: [char; 6] = [',', '.', ';', ':', '!', '?'];

/// [text] in espeak's spelling, clause by clause. misaki drops punctuation,
/// and Piper voices take their pauses and intonation from it, so each clause
/// is phonemised alone and its mark put back. A mark inside a token ("3.5",
/// "e.g") is not a clause end.
pub(crate) fn phonemize(g2p: &misaki_rs::G2P, text: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut clause = String::new();
    let flush = |clause: &mut String, mark: Option<char>, out: &mut String| -> Result<(), String> {
        let words = clause.trim();
        if !words.is_empty() {
            let (phonemes, _) = g2p.g2p(words).map_err(|e| format!("g2p: {e:?}"))?;
            let phonemes = espeak_style(&phonemes).split_whitespace().collect::<Vec<_>>().join(" ");
            if !phonemes.is_empty() {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(&phonemes);
            }
        }
        clause.clear();
        if let (Some(mark), false) = (mark, out.is_empty()) {
            out.push(mark);
        }
        Ok(())
    };
    let chars: Vec<char> = text.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        let ends = CLAUSE_MARKS.contains(&c)
            && chars.get(i + 1).is_none_or(|n| n.is_whitespace() || CLAUSE_MARKS.contains(n) || matches!(n, '"' | '\'' | ')' | '”' | '’'));
        if ends {
            flush(&mut clause, Some(c), &mut out)?;
        } else {
            clause.push(c);
        }
    }
    flush(&mut clause, None, &mut out)?;
    Ok(out)
}

/// Piper's id layout: BOS, then every phoneme followed by the pad, then EOS.
/// A two-char cluster the voice knows wins over its letters; a phoneme the
/// voice lacks is dropped rather than failing the sentence.
fn to_ids(phonemes: &str, map: &HashMap<String, Vec<i64>>) -> Vec<i64> {
    let pad = &map["_"];
    let mut ids = map["^"].clone();
    ids.extend(pad);
    let chars: Vec<char> = phonemes.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() {
            let pair: String = chars[i..i + 2].iter().collect();
            if let Some(found) = map.get(&pair) {
                ids.extend(found);
                ids.extend(pad);
                i += 2;
                continue;
            }
        }
        if let Some(found) = map.get(&chars[i].to_string()) {
            ids.extend(found);
            ids.extend(pad);
        }
        i += 1;
    }
    ids.extend(&map["$"]);
    ids
}

pub(crate) fn run(model_path: &str, config_path: &str, speed: f32, speaker: Option<i64>) {
    let voice = read_config(config_path).unwrap_or_else(|e| crate::die(&e));
    let g2p = crate::build_g2p(voice.gb);
    let t = Instant::now();
    let mut session = crate::load_session(model_path).unwrap_or_else(|e| crate::die(&format!("cannot load model {model_path}: {e}")));
    let has_sid = session.inputs().iter().any(|i| i.name() == "sid");
    let sid = (voice.speakers > 1 && has_sid).then(|| speaker.unwrap_or(0).clamp(0, voice.speakers - 1));
    eprintln!("model loaded in {}ms", t.elapsed().as_millis());
    eprintln!("READY rate={}", voice.sample_rate);
    crate::serve(|text| speak_one(text, &g2p, &voice, &mut session, speed, sid));
}

fn speak_one(text: &str, g2p: &misaki_rs::G2P, voice: &Voice, session: &mut Session, speed: f32, sid: Option<i64>) -> Result<(u128, usize), String> {
    let ids = to_ids(&phonemize(g2p, text)?, &voice.ids);
    // BOS, pad and EOS alone: nothing speakable.
    if ids.len() <= 3 {
        return Ok((0, 0));
    }
    let n = ids.len();
    let input = Tensor::from_array(([1usize, n], ids)).map_err(|e| e.to_string())?;
    let lengths = Tensor::from_array(([1usize], vec![n as i64])).map_err(|e| e.to_string())?;
    let scales = Tensor::from_array(([3usize], vec![voice.noise_scale, voice.length_scale / speed, voice.noise_w])).map_err(|e| e.to_string())?;

    let t = Instant::now();
    let outputs = match sid {
        Some(sid) => {
            let sid = Tensor::from_array(([1usize], vec![sid])).map_err(|e| e.to_string())?;
            session.run(ort::inputs!["input" => input, "input_lengths" => lengths, "scales" => scales, "sid" => sid])
        }
        None => session.run(ort::inputs!["input" => input, "input_lengths" => lengths, "scales" => scales]),
    }
    .map_err(|e| format!("inference: {e}"))?;
    let infer_ms = t.elapsed().as_millis();

    let (_, audio) = outputs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    // Piper's own volume rule: each utterance peak-normalised.
    let peak = audio.iter().fold(0.01f32, |m, s| m.max(s.abs()));
    crate::write_pcm(audio, 1.0 / peak, (voice.sample_rate / 5) as usize)?;
    Ok((infer_ms, audio.len()))
}
