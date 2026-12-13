// chat_images.rs, case by case.

use super::*;
use std::fs;
use std::path::PathBuf;

use image::{ImageBuffer, Rgb, Rgba};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cs-chat-images-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_png(path: &Path, w: u32, h: u32, alpha: bool) {
    if alpha {
        ImageBuffer::from_pixel(w, h, Rgba([10u8, 20, 30, 128])).save(path).unwrap();
    } else {
        ImageBuffer::from_pixel(w, h, Rgb([10u8, 20, 30])).save(path).unwrap();
    }
}

#[test]
fn sniffs_the_five_formats_by_their_magic() {
    assert_eq!(sniff(&[0x89, 0x50, 0x4E, 0x47, 0x0D]), Some("png"));
    assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
    assert_eq!(sniff(b"GIF89a"), Some("gif"));
    assert_eq!(sniff(b"BM\0\0"), Some("bmp"));
    assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
    assert_eq!(sniff(b"RIFF\0\0\0\0WAVE"), None);
    assert_eq!(sniff(b"PK\x03\x04"), None);
    assert_eq!(sniff(&[0x89, 0x50]), None);
}

#[test]
fn a_name_claims_a_picture_by_its_extension() {
    assert!(looks_like_image("/a/b/Shot.PNG"));
    assert!(looks_like_image(r"C:\pics\x.jpeg"));
    assert!(looks_like_image("/a/x.webp"));
    assert!(!looks_like_image("/a/notes.txt"));
    assert!(!looks_like_image("/a/png"));
    assert!(!looks_like_image("/a.png/readme"));
    assert_eq!(leaf(r"C:\pics\x.jpeg"), "x.jpeg");
    assert_eq!(leaf("/a/b/c.png"), "c.png");
}

#[test]
fn reads_the_attachment_line_as_parse_turn_attachments_does() {
    assert_eq!(attachments("look — Attached file(s): /a/one.png, /b/two.txt"), vec!["/a/one.png", "/b/two.txt"]);
    // A path holding ", " stays one path.
    assert_eq!(attachments("Attached file(s): /a/x, y.png, /b/z.png"), vec!["/a/x, y.png", "/b/z.png"]);
    assert_eq!(attachments(r"Attached file(s): C:\a\one.png, \\server\share\two.jpg"), vec![r"C:\a\one.png", r"\\server\share\two.jpg"]);
    // Not our line: a first segment that is no absolute path, or nothing.
    assert!(attachments("Attached file(s): one.png").is_empty());
    assert!(attachments("Attached file(s): ").is_empty());
    // A trailing separator re-joins onto the path before it.
    assert_eq!(attachments("Attached file(s): /a/x.png, "), vec!["/a/x.png, "]);
    assert!(attachments("no files here").is_empty());
    // The last marker wins.
    assert_eq!(attachments("I typed Attached file(s): /x — Attached file(s): /y.png"), vec!["/y.png"]);
}

#[test]
fn probes_a_picture_with_its_size() {
    let dir = scratch("ok");
    let png = dir.join("a.png");
    write_png(&png, 30, 20, false);
    let p = probe(&png);
    assert_eq!(p.problem, None);
    assert_eq!(p.format, Some("png"));
    assert_eq!((p.width, p.height), (Some(30), Some(20)));
    assert_eq!(p.mime(), Some("image/png"));
    assert!(p.bytes > 0);
}

#[test]
fn tells_the_failures_apart() {
    let dir = scratch("fail");
    assert_eq!(probe(&dir.join("gone.png")).problem, Some(Problem::Missing));
    // A directory where a file was expected reads as gone, as does a path through a file.
    assert_eq!(probe(&dir).problem, Some(Problem::Missing));
    let text = dir.join("text.png");
    fs::write(&text, "hello, not a picture").unwrap();
    assert_eq!(probe(&text.join("inside.png")).problem, Some(Problem::Missing));
    let not = probe(&text);
    assert_eq!(not.problem, Some(Problem::NotImage));
    assert_eq!(not.bytes, 20);

    // The format's magic, then bytes no codec takes: unreadable, no detail.
    let broken = dir.join("broken.png");
    fs::write(&broken, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]).unwrap();
    let b = probe(&broken);
    assert_eq!(b.problem, Some(Problem::Unreadable));
    assert_eq!(b.detail, None);

    // Over the ceiling, measured from the stat, never read.
    let big = dir.join("big.png");
    let f = fs::File::create(&big).unwrap();
    use std::io::Write as _;
    (&f).write_all(&[0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
    f.set_len(MAX_PREVIEW_BYTES + 1).unwrap();
    let t = probe(&big);
    assert_eq!(t.problem, Some(Problem::TooLarge));
    assert_eq!(t.format, Some("png"));
    assert_eq!(t.bytes, MAX_PREVIEW_BYTES + 1);
}

#[cfg(unix)]
#[test]
fn a_file_it_may_not_read_is_denied() {
    use std::os::unix::fs::PermissionsExt;
    let dir = scratch("denied");
    let png = dir.join("locked.png");
    write_png(&png, 4, 4, false);
    fs::set_permissions(&png, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::File::open(&png).is_ok() {
        return; // Running as root: nothing is denied.
    }
    let p = probe(&png);
    assert_eq!(p.problem, Some(Problem::Denied));
    assert!(p.detail.is_some());
    fs::set_permissions(&png, fs::Permissions::from_mode(0o644)).unwrap();
}

#[test]
fn a_user_message_lists_only_its_pictures_in_order() {
    let dir = scratch("message");
    let png = dir.join("shot.png");
    write_png(&png, 8, 6, false);
    let gone = dir.join("gone.jpg");
    let text = format!("see — Attached file(s): {}, {}, {}", png.display(), dir.join("notes.txt").display(), gone.display());
    let m = Message {
        id: "u1".into(),
        seq: 0,
        kind: crate::link_chat::Kind::User,
        text,
        at: 0,
        detail: String::new(),
        diff: String::new(),
        result: String::new(),
        result_is_error: false,
    };
    let extra = user_message(&m).unwrap();
    let images = extra["images"].as_array().unwrap();
    assert_eq!(images.len(), 2);
    assert_eq!(images[0]["name"], "shot.png");
    assert_eq!(images[0]["path"], png.to_string_lossy().as_ref());
    assert_eq!(images[0]["mime"], "image/png");
    assert_eq!((images[0]["width"].as_u64(), images[0]["height"].as_u64()), (Some(8), Some(6)));
    assert!(images[0].get("problem").is_none());
    assert_eq!(images[1]["name"], "gone.jpg");
    assert_eq!(images[1]["problem"], "missing");

    let plain = Message { text: "no files".into(), ..m };
    assert!(user_message(&plain).is_none());
}

#[test]
fn cover_and_contain_size_as_the_app_does() {
    // Cover: the short side fills the box.
    assert_eq!(target_size(4000, 2000, 100, 100, Fit::Cover), (200, 100));
    // An extreme strip is capped at four times the box's longest side.
    assert_eq!(target_size(10000, 100, 100, 100, Fit::Cover), (400, 4));
    // Contain: the long side fits.
    assert_eq!(target_size(4000, 3000, 1000, 1000, Fit::Contain), (1000, 750));
    // Never upscaled.
    assert_eq!(target_size(50, 40, 184, 184, Fit::Cover), (50, 40));
    assert_eq!(target_size(50, 40, 2000, 1000, Fit::Contain), (50, 40));
}

#[test]
fn reads_a_picture_whole_or_scaled() {
    let dir = scratch("read");
    let png = dir.join("photo.png");
    write_png(&png, 400, 200, false);
    let raw = fs::read(&png).unwrap();

    // No box, or a box it already fits: the file's own bytes.
    let whole = read(&png, None, Fit::Cover);
    assert_eq!(whole.data.as_ref().map(|(b, m)| (b.len(), *m)), Some((raw.len(), "image/png")));
    let fits = read(&png, Some((800, 800)), Fit::Contain);
    assert_eq!(fits.data.unwrap().0, raw);

    // Scaled: an opaque picture becomes a JPEG of the cover size.
    let thumb = read(&png, Some((100, 100)), Fit::Cover);
    let (bytes, mime) = thumb.data.unwrap();
    assert_eq!(mime, "image/jpeg");
    let img = image::load_from_memory(&bytes).unwrap();
    assert_eq!((img.width(), img.height()), (200, 100));
    // The probe still says the picture's own size.
    assert_eq!((thumb.probe.width, thumb.probe.height), (Some(400), Some(200)));

    // Transparency stays: a PNG.
    let clear = dir.join("clear.png");
    write_png(&clear, 400, 400, true);
    let (bytes, mime) = read(&clear, Some((40, 40)), Fit::Cover).data.unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 40);
}

#[test]
fn a_read_that_cannot_show_says_why() {
    let dir = scratch("readfail");
    let r = read(&dir.join("gone.png"), Some((92, 92)), Fit::Cover);
    assert_eq!(r.probe.problem, Some(Problem::Missing));
    assert!(r.data.is_none());

    let text = dir.join("x.gif");
    fs::write(&text, "nope").unwrap();
    assert_eq!(read(&text, None, Fit::Cover).probe.problem, Some(Problem::NotImage));
}

#[test]
fn the_wire_keys_are_only_what_is_known() {
    let mut out = Map::new();
    Probe { problem: Some(Problem::TooLarge), format: Some("jpg"), bytes: 60, ..Probe::default() }.insert_into(&mut out);
    assert_eq!(Value::Object(out), json!({"problem": "tooLarge", "bytes": 60, "mime": "image/jpeg"}));
}
