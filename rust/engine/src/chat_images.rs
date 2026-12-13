// The pictures a message was sent with. [user_message] is the
// desk fold's hook for an operator message; `server/chat_images.rs` reads a
// picture for the client (`readChatImage`) through [read].
//
// What counts as a picture is decided as the app decides it: the name claims
// a picture format to get a tile at all, and
// a stat and the first bytes ([probe]) decide whether the
// tile is a thumbnail or says which of five things is wrong.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Cursor, Read as _};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use image::{DynamicImage, ImageFormat, ImageReader};
use serde_json::{json, Map, Value};

use crate::link_chat::Message;

/// The largest file a preview decodes. A decode costs
/// width x height x 4 bytes whatever the compression.
pub const MAX_PREVIEW_BYTES: u64 = 48 * 1024 * 1024;

/// An extreme strip's cover decode is capped
/// at this many times the box's longest side.
const COVER_OVERHANG: f64 = 4.0;

/// A GIF this small crosses as it is, so it still moves; scaling one keeps
/// only its first frame.
const GIF_AS_IS_BYTES: u64 = 8 * 1024 * 1024;

const MARKER: &str = "Attached file(s): ";
const SEPARATOR: &str = ", ";
const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

/// Why an attached path cannot be previewed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// Not a file at that path any more (moved, deleted, drive gone).
    Missing,
    /// There, but this process may not read it.
    Denied,
    /// The bytes are no picture format the chat draws.
    NotImage,
    /// A picture, but over [MAX_PREVIEW_BYTES].
    TooLarge,
    /// There and readable, and reading it still failed. With no detail, the
    /// picture's data would not decode.
    Unreadable,
}

impl Problem {
    pub fn name(self) -> &'static str {
        match self {
            Problem::Missing => "missing",
            Problem::Denied => "denied",
            Problem::NotImage => "notImage",
            Problem::TooLarge => "tooLarge",
            Problem::Unreadable => "unreadable",
        }
    }
}

/// What a probe found: [problem] None is a picture the chat can draw.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Probe {
    pub problem: Option<Problem>,
    /// The sniffed format as an extension (`png`, `jpg`, ...).
    pub format: Option<&'static str>,
    /// The file's size, 0 when it could not be measured.
    pub bytes: u64,
    /// The OS's own words for a failure.
    pub detail: Option<String>,
    /// The picture's own pixels, when its header gave them.
    pub width: Option<u32>,
    pub height: Option<u32>,
}

impl Probe {
    fn failed(problem: Problem, bytes: u64, detail: Option<String>) -> Self {
        Probe { problem: Some(problem), bytes, detail, ..Probe::default() }
    }

    pub fn mime(&self) -> Option<&'static str> {
        self.format.map(mime_of)
    }

    /// The probe's wire keys (ChatImage, chatImage): problem, bytes, detail,
    /// mime, width, height, each only when known.
    pub fn insert_into(&self, out: &mut Map<String, Value>) {
        if let Some(problem) = self.problem {
            out.insert("problem".into(), json!(problem.name()));
        }
        if self.bytes > 0 {
            out.insert("bytes".into(), json!(self.bytes));
        }
        if let Some(detail) = &self.detail {
            out.insert("detail".into(), json!(detail));
        }
        if let Some(mime) = self.mime() {
            out.insert("mime".into(), json!(mime));
        }
        if let (Some(w), Some(h)) = (self.width, self.height) {
            out.insert("width".into(), json!(w));
            out.insert("height".into(), json!(h));
        }
    }
}

/// The format from magic bytes, or None.
pub fn sniff(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 4 {
        return None;
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF8") {
        return Some("gif");
    }
    if bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

fn mime_of(format: &str) -> &'static str {
    match format {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "image/bmp",
    }
}

fn image_format(format: &str) -> ImageFormat {
    match format {
        "png" => ImageFormat::Png,
        "jpg" => ImageFormat::Jpeg,
        "gif" => ImageFormat::Gif,
        "webp" => ImageFormat::WebP,
        _ => ImageFormat::Bmp,
    }
}

/// Whether the name claims a picture format.
pub fn looks_like_image(path: &str) -> bool {
    let name = leaf(path);
    name.rfind('.').is_some_and(|dot| IMAGE_EXTENSIONS.contains(&name[dot + 1..].to_ascii_lowercase().as_str()))
}

/// `ChatAttachment.name`: what follows the last slash of either kind.
pub fn leaf(path: &str) -> &str {
    path.rfind(['/', '\\']).map_or(path, |at| &path[at + 1..])
}

/// The paths on a turn's trailing
/// `Attached file(s): ` line, in send order; none when there is no such line
/// of absolute paths.
pub fn attachments(raw: &str) -> Vec<String> {
    let Some(at) = raw.rfind(MARKER) else {
        return Vec::new();
    };
    let tail = &raw[at + MARKER.len()..];
    if tail.trim().is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    for segment in tail.split(SEPARATOR) {
        if starts_absolute(segment) {
            out.push(segment.to_string());
        } else if let Some(last) = out.last_mut() {
            // A path may hold ", " itself.
            last.push_str(SEPARATOR);
            last.push_str(segment);
        } else {
            return Vec::new();
        }
    }
    if out.iter().any(|p| p.trim().is_empty()) {
        return Vec::new();
    }
    out
}

fn starts_absolute(segment: &str) -> bool {
    let b = segment.as_bytes();
    segment.starts_with('/')
        || segment.starts_with(r"\\")
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
}

/// A stat and the first bytes of [path], and the picture's
/// size from its header when those pass. Never fails: what went wrong is the
/// probe's [Probe::problem].
pub fn probe(path: &Path) -> Probe {
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Probe::failed(Problem::Missing, 0, None),
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied => return Probe::failed(Problem::Denied, 0, detail_of(&e)),
        // A path through a file (ENOTDIR) is as gone as a missing one.
        Err(e) if e.kind() == io::ErrorKind::NotADirectory => return Probe::failed(Problem::Missing, 0, None),
        Err(e) => return Probe::failed(Problem::Unreadable, 0, detail_of(&e)),
    };
    // A directory where a file was expected reads as gone.
    if !meta.is_file() {
        return Probe::failed(Problem::Missing, 0, None);
    }
    let bytes = meta.len();
    let cache_key = (path.to_string_lossy().into_owned(), bytes, meta.modified().ok());
    if let Some(hit) = cached(&cache_key) {
        return hit;
    }
    let found = probe_file(path, bytes);
    remember(cache_key, &found);
    found
}

fn probe_file(path: &Path, bytes: u64) -> Probe {
    let mut header = Vec::with_capacity(16);
    let read = File::open(path).and_then(|f| f.take(16).read_to_end(&mut header));
    if let Err(e) = read {
        let problem = if e.kind() == io::ErrorKind::PermissionDenied { Problem::Denied } else { Problem::Unreadable };
        return Probe::failed(problem, bytes, detail_of(&e));
    }
    let Some(format) = sniff(&header) else {
        return Probe::failed(Problem::NotImage, bytes, None);
    };
    if bytes > MAX_PREVIEW_BYTES {
        return Probe { problem: Some(Problem::TooLarge), format: Some(format), bytes, ..Probe::default() };
    }
    let dims = ImageReader::open(path)
        .map(|mut r| {
            r.set_format(image_format(format));
            r
        })
        .ok()
        .and_then(|r| r.into_dimensions().ok());
    match dims {
        Some((w, h)) => Probe { problem: None, format: Some(format), bytes, detail: None, width: Some(w), height: Some(h) },
        // The header the codec refuses: its data would not decode.
        None => Probe { problem: Some(Problem::Unreadable), format: Some(format), bytes, ..Probe::default() },
    }
}

type CacheKey = (String, u64, Option<SystemTime>);

/// Probes already run, by path, size and modified time, so a chat read again
/// does not open every picture again; a file that changes is probed afresh.
fn cache() -> &'static Mutex<HashMap<CacheKey, Probe>> {
    static CACHE: OnceLock<Mutex<HashMap<CacheKey, Probe>>> = OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

fn cached(key: &CacheKey) -> Option<Probe> {
    cache().lock().ok()?.get(key).cloned()
}

fn remember(key: CacheKey, probe: &Probe) {
    if let Ok(mut map) = cache().lock() {
        if map.len() >= 1024 {
            map.clear();
        }
        map.insert(key, probe.clone());
    }
}

/// The OS's message for [e], without Rust's ` (os error N)` tail.
fn detail_of(e: &io::Error) -> Option<String> {
    let text = e.to_string();
    let text = match text.rfind(" (os error ") {
        Some(at) => text[..at].to_string(),
        None => text,
    };
    (!text.trim().is_empty()).then_some(text)
}

/// One attached picture as `ChatImage`: its path and name, and the probe.
pub fn chat_image(path: &str) -> Value {
    let mut out = Map::new();
    out.insert("path".into(), json!(path));
    out.insert("name".into(), json!(leaf(path)));
    probe(Path::new(path)).insert_into(&mut out);
    Value::Object(out)
}

/// What an operator message adds beside it: its `images`, the attached files
/// whose names claim a picture, in the order they went; None without any.
pub fn user_message(m: &Message) -> Option<Map<String, Value>> {
    let images: Vec<Value> = attachments(&m.text).iter().filter(|path| looks_like_image(path)).map(|path| chat_image(path)).collect();
    if images.is_empty() {
        return None;
    }
    let mut out = Map::new();
    out.insert("images".into(), Value::Array(images));
    Some(out)
}

/// How a picture is sized to its box.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fit {
    /// A thumbnail: covers the box (`ChatThumbImage.targetSize`).
    Cover,
    /// The lightbox: fits inside it.
    Contain,
}

/// The size a [w] x [h] picture decodes to for a [box_w] x [box_h] box,
/// never upscaled.
pub fn target_size(w: u32, h: u32, box_w: u32, box_h: u32, fit: Fit) -> (u32, u32) {
    let (fw, fh, bw, bh) = (f64::from(w), f64::from(h), f64::from(box_w), f64::from(box_h));
    let s = match fit {
        Fit::Cover => (bw / fw).max(bh / fh).min(COVER_OVERHANG * bw.max(bh) / fw.max(fh)),
        Fit::Contain => (bw / fw).min(bh / fh),
    };
    if s >= 1.0 {
        return (w, h);
    }
    let side = |n: f64| ((n * s).ceil() as u32).max(1);
    (side(fw), side(fh))
}

/// A picture as readChatImage sends it.
#[derive(Debug, Default)]
pub struct Read {
    pub probe: Probe,
    /// The bytes sent and their type, None with a problem.
    pub data: Option<(Vec<u8>, &'static str)>,
}

/// [path] probed, then read and scaled to the box when given: the original
/// bytes when they already fit (and any GIF small enough to keep moving),
/// otherwise re-encoded as PNG (with transparency) or JPEG.
pub fn read(path: &Path, size: Option<(u32, u32)>, fit: Fit) -> Read {
    let mut probe = probe(path);
    let (Some(format), None) = (probe.format, probe.problem) else {
        return Read { probe, data: None };
    };
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(e) => {
            probe.problem = Some(match e.kind() {
                io::ErrorKind::NotFound => Problem::Missing,
                io::ErrorKind::PermissionDenied => Problem::Denied,
                _ => Problem::Unreadable,
            });
            probe.detail = detail_of(&e).filter(|_| probe.problem != Some(Problem::Missing));
            return Read { probe, data: None };
        }
    };
    let (w, h) = (probe.width.unwrap_or(0), probe.height.unwrap_or(0));
    let target = size.map(|(bw, bh)| target_size(w, h, bw.max(1), bh.max(1), fit));
    let keep = target.is_none_or(|t| t == (w, h)) || (format == "gif" && probe.bytes <= GIF_AS_IS_BYTES);
    if keep {
        return Read { data: Some((raw, mime_of(format))), probe };
    }
    let (tw, th) = target.unwrap_or((w, h));
    match image::load_from_memory_with_format(&raw, image_format(format)) {
        Ok(img) => match encode(&img.thumbnail_exact(tw, th)) {
            Some(data) => Read { probe, data: Some(data) },
            None => undecodable(probe),
        },
        Err(_) => undecodable(probe),
    }
}

/// The picture's data would not decode: unreadable with no detail.
fn undecodable(mut probe: Probe) -> Read {
    probe.problem = Some(Problem::Unreadable);
    probe.detail = None;
    Read { probe, data: None }
}

fn encode(img: &DynamicImage) -> Option<(Vec<u8>, &'static str)> {
    let mut out = Cursor::new(Vec::new());
    if img.color().has_alpha() {
        img.write_to(&mut out, ImageFormat::Png).ok()?;
        return Some((out.into_inner(), "image/png"));
    }
    let rgb = DynamicImage::ImageRgb8(img.to_rgb8());
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85);
    rgb.write_with_encoder(encoder).ok()?;
    Some((out.into_inner(), "image/jpeg"))
}

#[cfg(test)]
#[path = "chat_images_tests.rs"]
mod tests;
