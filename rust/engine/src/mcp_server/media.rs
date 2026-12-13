// `read_image_as_png`. A BMP is decoded, filtered and chunked into a PNG,
// deflated with miniz_oxide through flate2.

use std::fs;
use std::io::Write;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{json_out, Answer};

// ---- read_image_as_png

pub fn image_definition() -> Value {
    json!({
        "name": "read_image_as_png",
        "description": super::tools::prompt("read_image_as_png"),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Absolute path of the image file to read (must exist and must actually be an image - the format is sniffed from its bytes, not its extension)."},
                "output": {"type": "string", "description": "Absolute path for the PNG. Defaults to the source path with a .png extension, i.e. next to the original."},
            },
            "required": ["path"],
        },
    })
}

fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.len() < 4 {
        return None;
    }
    if b[..4] == [0x89, 0x50, 0x4E, 0x47] {
        return Some("png");
    }
    if b[..3] == [0xFF, 0xD8, 0xFF] {
        return Some("jpg");
    }
    if b[..4] == [0x47, 0x49, 0x46, 0x38] {
        return Some("gif");
    }
    if b[..2] == [0x42, 0x4D] {
        return Some("bmp");
    }
    if b.len() >= 12 && b[..4] == [0x52, 0x49, 0x46, 0x46] && b[8..12] == [0x57, 0x45, 0x42, 0x50] {
        return Some("webp");
    }
    None
}

fn absolute(path: &str) -> bool {
    path.starts_with('/') || path.starts_with("\\\\") || regex::Regex::new(r"^[A-Za-z]:[\\/]").unwrap().is_match(path)
}

fn without_extension(path: &str) -> String {
    let leaf_start = path.replace('\\', "/").rfind('/').map_or(0, |i| i + 1);
    match path.rfind('.') {
        Some(dot) if dot > leaf_start => path[..dot].to_string(),
        _ => path.to_string(),
    }
}

struct Decoded {
    width: usize,
    height: usize,
    channels: usize,
    pixels: Vec<u8>,
}

fn u32le(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// Decodes a BMP; Err says why it cannot.
fn decode_bmp(b: &[u8]) -> Result<Decoded, String> {
    if b.len() < 26 || b[0] != 0x42 || b[1] != 0x4D {
        return Err("not a BMP: the file does not start with the \"BM\" signature.".into());
    }
    let pixel_offset = u32le(b, 10) as usize;
    let dib = u32le(b, 14) as usize;
    if dib < 40 {
        return Err(format!(
            "unsupported BMP: DIB header is {dib} bytes (BITMAPCOREHEADER or similar). Only BITMAPINFOHEADER and later (40+ bytes) are supported."
        ));
    }
    if b.len() < 14 + dib {
        return Err("truncated BMP: the DIB header is cut off.".into());
    }
    let width = u32le(b, 18) as i32;
    let raw_height = u32le(b, 22) as i32;
    let bpp = u16::from_le_bytes([b[28], b[29]]) as usize;
    let compression = u32le(b, 30);
    if width <= 0 || raw_height == 0 {
        return Err(format!("invalid BMP: dimensions are {width}x{raw_height}."));
    }
    let top_down = raw_height < 0;
    let height = raw_height.unsigned_abs() as usize;
    let width = width as usize;
    if compression != 0 && compression != 3 {
        let name = match compression {
            1 => "BI_RLE8",
            2 => "BI_RLE4",
            4 => "embedded JPEG",
            5 => "embedded PNG",
            6 => "BI_ALPHABITFIELDS",
            _ => "unrecognised",
        };
        return Err(format!("unsupported BMP: compression method {compression} ({name}). Only uncompressed BMPs are supported."));
    }
    if bpp != 24 && bpp != 32 {
        return Err(format!(
            "unsupported BMP: {bpp}-bit pixels. Only uncompressed 24-bit and 32-bit BMPs are supported (a palettized or high-colour BMP needs a real image library)."
        ));
    }
    let mut has_alpha = false;
    if compression == 3 {
        if bpp != 32 || b.len() < 14 + 52 {
            return Err(format!("unsupported BMP: BI_BITFIELDS with {bpp}-bit pixels."));
        }
        let (r, g, bl) = (u32le(b, 54), u32le(b, 58), u32le(b, 62));
        if r != 0x00FF_0000 || g != 0x0000_FF00 || bl != 0x0000_00FF {
            return Err(format!(
                "unsupported BMP: non-standard BI_BITFIELDS channel masks (R=0x{r:x}, G=0x{g:x}, B=0x{bl:x}). Only the standard BGRA layout is supported."
            ));
        }
        if dib >= 56 && b.len() >= 14 + 56 {
            has_alpha = u32le(b, 66) == 0xFF00_0000;
        }
    }
    let bytes_per_pixel = bpp / 8;
    let stride = (bpp * width).div_ceil(32) * 4;
    let needed = pixel_offset + stride * height;
    if pixel_offset < 14 + dib || b.len() < needed {
        return Err(format!("truncated BMP: expected {needed} bytes of pixel data but the file is {} bytes.", b.len()));
    }
    let mut keep_alpha = false;
    if bytes_per_pixel == 4 {
        let (mut non_zero, mut non_opaque) = (false, false);
        let mut y = 0;
        while y < height && !(non_zero && non_opaque) {
            let mut i = pixel_offset + y * stride + 3;
            for _ in 0..width {
                let a = b[i];
                non_zero |= a != 0;
                non_opaque |= a != 0xFF;
                i += 4;
            }
            y += 1;
        }
        keep_alpha = (has_alpha || non_zero) && non_opaque;
    }
    let channels = if keep_alpha { 4 } else { 3 };
    let mut pixels = Vec::with_capacity(width * height * channels);
    for y in 0..height {
        let src = if top_down { y } else { height - 1 - y };
        let mut i = pixel_offset + src * stride;
        for _ in 0..width {
            pixels.extend_from_slice(&[b[i + 2], b[i + 1], b[i]]);
            if keep_alpha {
                pixels.push(b[i + 3]);
            }
            i += bytes_per_pixel;
        }
    }
    Ok(Decoded { width, height, channels, pixels })
}

/// Each row with the filter of least summed magnitude.
fn filter_scanlines(img: &Decoded) -> Vec<u8> {
    let bpp = img.channels;
    let row = img.width * bpp;
    let mut out = Vec::with_capacity(img.height * (row + 1));
    let mut prior = vec![0u8; row];
    let mut candidates = vec![vec![0u8; row]; 5];
    for y in 0..img.height {
        let start = y * row;
        let (mut best, mut best_score) = (0usize, -1i64);
        for (f, buf) in candidates.iter_mut().enumerate() {
            let mut score = 0i64;
            for i in 0..row {
                let raw = img.pixels[start + i] as i32;
                let left = if i >= bpp { img.pixels[start + i - bpp] as i32 } else { 0 };
                let up = prior[i] as i32;
                let up_left = if i >= bpp { prior[i - bpp] as i32 } else { 0 };
                let value = match f {
                    0 => raw,
                    1 => raw - left,
                    2 => raw - up,
                    3 => raw - ((left + up) >> 1),
                    _ => raw - paeth(left, up, up_left),
                };
                let byte = (value & 0xFF) as u8;
                buf[i] = byte;
                score += if byte < 128 { byte as i64 } else { 256 - byte as i64 };
            }
            if best_score < 0 || score < best_score {
                best_score = score;
                best = f;
            }
        }
        out.push(best as u8);
        out.extend_from_slice(&candidates[best]);
        prior.copy_from_slice(&img.pixels[start..start + row]);
    }
    out
}

fn paeth(a: i32, b: i32, c: i32) -> i32 {
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut crc = flate2::Crc::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.sum().to_be_bytes());
}

/// RGB or RGBA, 8-bit, zlib level 6.
fn encode_png(img: &Decoded) -> Result<Vec<u8>, String> {
    let mut out = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&(img.width as u32).to_be_bytes());
    ihdr.extend_from_slice(&(img.height as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, if img.channels == 4 { 6 } else { 2 }, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(6));
    z.write_all(&filter_scanlines(img)).map_err(|e| e.to_string())?;
    let compressed = z.finish().map_err(|e| e.to_string())?;
    chunk(&mut out, b"IDAT", &compressed);
    chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

/// `File.lastModified`, or its exception's text.
fn modified_ms(path: &Path) -> Result<i64, String> {
    let fail = |e: std::io::Error| super::dart_io::fs_error("Cannot retrieve modification time", &path.to_string_lossy(), &e);
    let t = fs::metadata(path).and_then(|m| m.modified()).map_err(fail)?;
    Ok(t.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64))
}

pub fn read_image_as_png(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    // A string or nothing, then made absolute against the launch dir.
    let arg = |k: &str| -> Result<Option<String>, String> {
        match args.get(k) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) if s.trim().is_empty() => Ok(Some(s.clone())),
            Some(Value::String(s)) => {
                let t = s.trim();
                Ok(Some(if Path::new(t).is_absolute() { t.to_string() } else { ctx.resolve(t) }))
            }
            Some(v) => Err(super::tools::cast_error(v, "String?")),
        }
    };
    let (path, output) = match (arg("path"), arg("output")) {
        (Ok(p), Ok(o)) => (p, o),
        (Err(e), _) | (_, Err(e)) => return Answer::Thrown(e),
    };
    let Some(source) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) else {
        return Answer::Text("Error: path is required.".into());
    };
    if !absolute(&source) {
        return Answer::Text(format!("Error: path must be absolute: {source}"));
    }
    if !Path::new(&source).is_file() {
        return Answer::Text(format!("Error: file not found: {source}"));
    }
    let bytes = match super::dart_io::read_bytes(Path::new(&source)) {
        Ok(bytes) => bytes,
        Err(e) => return Answer::Text(format!("Error: could not read {source}: {e}")),
    };
    let Some(format) = sniff(&bytes) else {
        return Answer::Text(format!(
            "Error: {source} is not a recognised image (expected PNG, JPEG, GIF, WEBP or BMP magic bytes). This tool only converts images."
        ));
    };
    if format != "bmp" {
        return Answer::Text(json_out(json!({
            "converted": false,
            "format": format,
            "path": source,
            "summary": format!("Already a {format} - read this path directly. Not re-encoded: a round trip through PNG would cost quality and gain nothing."),
        })));
    }
    let out_path = output.map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).unwrap_or_else(|| format!("{}.png", without_extension(&source)));
    if !absolute(&out_path) {
        return Answer::Text(format!("Error: output must be absolute: {out_path}"));
    }
    if out_path == source {
        return Answer::Text("Error: output would overwrite the source file.".into());
    }
    let out = Path::new(&out_path);
    if out.is_file() {
        let existing = match super::dart_io::read_bytes(out) {
            Ok(bytes) => bytes,
            Err(e) => return Answer::Thrown(e),
        };
        if sniff(&existing) != Some("png") {
            return Answer::Text(format!("Error: {out_path} already exists and is not a PNG. Pass a different output path."));
        }
        let (out_at, src_at) = match (modified_ms(out), modified_ms(Path::new(&source))) {
            (Ok(o), Ok(s)) => (o, s),
            (Err(e), _) | (_, Err(e)) => return Answer::Thrown(e),
        };
        if out_at >= src_at {
            return Answer::Text(json_out(json!({
                "converted": false,
                "reused": true,
                "format": "png",
                "path": out_path,
                "summary": "Already converted - read this path directly.",
            })));
        }
    }
    let decoded = match decode_bmp(&bytes) {
        Ok(d) => d,
        Err(why) => return Answer::Text(format!("Error: cannot convert {source} - {why}")),
    };
    let png = match encode_png(&decoded) {
        Ok(png) => png,
        Err(e) => return Answer::Text(format!("Error: cannot convert {source}: {e}")),
    };
    let written = out.parent().map_or(Ok(()), super::dart_io::create_dir).and_then(|_| super::dart_io::write(out, &png));
    if let Err(e) = written {
        return Answer::Text(format!("Error: could not write {out_path}: {e}"));
    }
    Answer::Text(json_out(json!({
        "converted": true,
        "format": "png",
        "path": out_path,
        "width": decoded.width,
        "height": decoded.height,
        "summary": format!("Converted the BMP to a PNG beside it. Read \"{out_path}\" with your normal file reader; the original BMP is untouched."),
    })))
}
