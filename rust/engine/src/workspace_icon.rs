//! A workspace's own icon (wsicon1): a picture kept in its dir as `icon.png`
//! (scaled down to a tile) or `icon.svg`, told to a client as a data URL on
//! its `Workspace`. The operator picks a file, or the engine looks through
//! the workspace's projects for a square logo or app icon: the files that
//! could be one are ranked by name, shape and size, and one quick headless
//! call picks among the best by their paths. With no answer the top-ranked
//! one is taken.

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use image::{ImageFormat, ImageReader};
use regex::Regex;

use crate::wire::ERROR_BAD_REQUEST;
use crate::workspaces::WsError;

/// The side a raster icon is scaled down to: a tile at twice its size on a dense screen, with room.
const SIDE: u32 = 128;

/// A picture larger than this is not read.
const MAX_SOURCE_BYTES: u64 = 16 * 1024 * 1024;

/// An SVG is kept whole, so it rides every workspace list.
const MAX_SVG_BYTES: u64 = 256 * 1024;

const RASTER: &str = "icon.png";
const VECTOR: &str = "icon.svg";

const PICK: &str = include_str!("../../../prompts/workspace-icon/pick.md");
const CANDIDATES_SLOT: &str = "{{candidates}}";

/// How deep under a project a logo is looked for.
const MAX_DEPTH: usize = 5;

/// A scan stops reading directories after this many entries, so a huge project cannot hold it.
const MAX_ENTRIES: usize = 60_000;

/// How many ranked files the quick model is shown.
const SHOWN: usize = 24;

/// Folders that hold other people's files, or build output.
const SKIPPED_DIRS: [&str; 20] = [
    "node_modules",
    "target",
    "vendor",
    "pods",
    "deriveddata",
    "venv",
    "__pycache__",
    "coverage",
    "storybook-static",
    "tmp",
    "temp",
    "worktrees",
    "fixtures",
    "__tests__",
    "tests",
    "test",
    "examples",
    "samples",
    "screenshots",
    "third_party",
];

/// A name that says a file is the project's mark, and how strongly: the words
/// a file's stem has to hold, whole and in a row (`app-icon`, `app_icon` and
/// `App Icon` are all "app" then "icon").
const NAMES: [(&[&str], i32); 12] = [
    (&["logo"], 50),
    (&["app", "icon"], 46),
    (&["appicon"], 46),
    (&["apple", "touch", "icon"], 44),
    (&["android", "chrome"], 42),
    (&["ic", "launcher"], 42),
    (&["icon"], 40),
    (&["brand"], 30),
    (&["emblem"], 30),
    (&["favicon"], 30),
    (&["mark"], 26),
    (&["logomark"], 50),
];

fn refuse(why: impl Into<String>) -> WsError {
    (ERROR_BAD_REQUEST, why.into())
}

/// The workspace's icon as a data URL, when it has one.
pub fn data_url(workspace: &Path) -> Option<String> {
    let encode = |bytes: Vec<u8>, mime: &str| format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
    if let Ok(bytes) = fs::read(workspace.join(RASTER)) {
        return Some(encode(bytes, "image/png"));
    }
    let bytes = fs::read(workspace.join(VECTOR)).ok()?;
    Some(encode(bytes, "image/svg+xml"))
}

/// Takes the icon off; the workspace shows its letter again.
pub fn clear(workspace: &Path) {
    let _ = fs::remove_file(workspace.join(RASTER));
    let _ = fs::remove_file(workspace.join(VECTOR));
}

fn is_svg(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("svg"))
}

/// Square, give or take a rounding: the tile is one, and a picture of another
/// shape would be shrunk into it with bars beside it.
fn is_square(width: u32, height: u32) -> bool {
    // In u64: an SVG may say any size, and a side in the tens of millions overflows a u32 here.
    let (long, short) = (u64::from(width.max(height)), u64::from(width.min(height)));
    short > 0 && (long - short) * 100 <= long * 6
}

/// Makes [source] the workspace's icon: an SVG is kept as it is, any other
/// picture is scaled to fit the tile and kept as a PNG. Only a square picture
/// is taken, whether a person chose it or the scan found it.
pub fn set(workspace: &Path, source: &Path) -> Result<(), WsError> {
    let bytes = fs::metadata(source).map_err(|e| refuse(format!("{}: {e}", source.display())))?.len();
    let unreadable = |why: String| refuse(format!("{}: {why}", source.display()));
    let not_square = |width: u32, height: u32| unreadable(format!("an icon has to be square, and this is {width} by {height}"));
    fs::create_dir_all(workspace).map_err(|e| unreadable(e.to_string()))?;
    if is_svg(source) {
        if bytes > MAX_SVG_BYTES {
            return Err(unreadable("the SVG is too large for an icon".into()));
        }
        let text = fs::read_to_string(source).map_err(|e| unreadable(e.to_string()))?;
        if !text.contains("<svg") {
            return Err(unreadable("not an SVG".into()));
        }
        match svg_size(source) {
            Some((width, height)) if is_square(width, height) => {}
            Some((width, height)) => return Err(not_square(width, height)),
            None => return Err(unreadable("an icon has to be square, and this SVG does not say its size".into())),
        }
        crate::workspaces::write_file(&workspace.join(VECTOR), &text)?;
        let _ = fs::remove_file(workspace.join(RASTER));
        return Ok(());
    }
    if bytes > MAX_SOURCE_BYTES {
        return Err(unreadable("the picture is too large for an icon".into()));
    }
    let picture = ImageReader::open(source)
        .and_then(|r| r.with_guessed_format())
        .map_err(|e| unreadable(e.to_string()))?
        .decode()
        .map_err(|e| unreadable(format!("not a picture this can read ({e})")))?;
    if !is_square(picture.width(), picture.height()) {
        return Err(not_square(picture.width(), picture.height()));
    }
    let scaled = if picture.width() > SIDE || picture.height() > SIDE { picture.thumbnail(SIDE, SIDE) } else { picture };
    let mut out = Cursor::new(Vec::new());
    scaled.write_to(&mut out, ImageFormat::Png).map_err(|e| unreadable(e.to_string()))?;
    // Through a temp file and a rename, so a list read meanwhile never finds half a picture.
    crate::workspaces::write_bytes(&workspace.join(RASTER), &out.into_inner())?;
    let _ = fs::remove_file(workspace.join(VECTOR));
    Ok(())
}

/// Makes the SVG [text] the workspace's icon, as the app's own marks are
/// given (the Mod Space's, `mod_space.rs`): kept whole, as [set] keeps one.
pub fn set_svg_text(workspace: &Path, text: &str) -> Result<(), WsError> {
    if !text.contains("<svg") || text.len() as u64 > MAX_SVG_BYTES {
        return Err(refuse("not an SVG this keeps as an icon"));
    }
    fs::create_dir_all(workspace).map_err(|e| refuse(format!("{}: {e}", workspace.display())))?;
    crate::workspaces::write_file(&workspace.join(VECTOR), text)?;
    let _ = fs::remove_file(workspace.join(RASTER));
    Ok(())
}

/// Makes the picture in [url] (a `data:` URL as [data_url] gives, from the
/// space's source computer) the workspace's icon, held to the checks [set]
/// makes; an empty [url] takes the icon off. The same picture is left as it is.
pub fn set_from_data_url(workspace: &Path, url: &str) -> Result<(), WsError> {
    let url = url.trim();
    if url.is_empty() {
        clear(workspace);
        return Ok(());
    }
    if data_url(workspace).as_deref() == Some(url) {
        return Ok(());
    }
    let (ext, cap, body) = if let Some(body) = url.strip_prefix("data:image/png;base64,") {
        ("png", MAX_SOURCE_BYTES, body)
    } else if let Some(body) = url.strip_prefix("data:image/svg+xml;base64,") {
        ("svg", MAX_SVG_BYTES, body)
    } else {
        return Err(refuse("an icon comes as a PNG or SVG data URL"));
    };
    // Base64 is four characters for three bytes: a body past the cap is refused before it is decoded.
    if body.len() as u64 > cap / 3 * 4 + 4 {
        return Err(refuse("the picture is too large for an icon"));
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(body).map_err(|e| refuse(format!("the icon is not base64 ({e})")))?;
    fs::create_dir_all(workspace).map_err(|e| refuse(e.to_string()))?;
    let incoming = workspace.join(format!(".icon-incoming.{ext}"));
    crate::workspaces::write_bytes(&incoming, &bytes)?;
    let done = set(workspace, &incoming);
    let _ = fs::remove_file(&incoming);
    done
}

/// A file that could be the workspace's icon.
#[derive(Debug, Clone)]
pub struct Candidate {
    pub path: PathBuf,
    /// The path as the quick model reads it: the project's own folder name, then the way down.
    pub shown: String,
    pub width: u32,
    pub height: u32,
    pub score: i32,
}

/// An SVG's size from its `viewBox`, else its `width` and `height`.
fn svg_size(path: &Path) -> Option<(u32, u32)> {
    let text = fs::read_to_string(path).ok()?;
    let tag_at = text.find("<svg")?;
    let tag = &text[tag_at..text[tag_at..].find('>').map(|end| tag_at + end)?];
    let view_box = Regex::new(r#"viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"#).unwrap();
    // No picture is a million units a side; one that says so is not measured.
    let whole = |n: &str| n.parse::<f64>().ok().filter(|n| (1.0..=1_000_000.0).contains(n)).map(|n| n.round() as u32);
    if let Some(found) = view_box.captures(tag) {
        return Some((whole(&found[1])?, whole(&found[2])?));
    }
    let side = |name: &str| {
        let attr = Regex::new(&format!(r#"\s{name}\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']"#)).unwrap();
        attr.captures(tag).and_then(|found| whole(&found[1]))
    };
    Some((side("width")?, side("height")?))
}

fn size_of(path: &Path) -> Option<(u32, u32)> {
    if is_svg(path) {
        return svg_size(path);
    }
    ImageReader::open(path).ok()?.with_guessed_format().ok()?.into_dimensions().ok()
}

/// [stem]'s words, lowercased: split at anything that is not a letter or a
/// digit, where a lower-case letter meets a capital (`appIcon`), and where
/// letters meet digits (`logo192`).
fn words(stem: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut before: Option<char> = None;
    for c in stem.chars() {
        if !c.is_alphanumeric() {
            out.push(String::new());
        } else {
            let turns = before.is_some_and(|b| {
                (b.is_lowercase() && c.is_uppercase()) || (b.is_alphabetic() && c.is_numeric()) || (b.is_numeric() && c.is_alphabetic())
            });
            if turns {
                out.push(String::new());
            }
            out.last_mut().unwrap().extend(c.to_lowercase());
        }
        before = Some(c);
    }
    out.retain(|word| !word.is_empty());
    out
}

fn has_words(words: &[String], wanted: &[&str]) -> bool {
    words.windows(wanted.len()).any(|run| run.iter().zip(wanted).all(|(have, want)| have == want))
}

/// How well [words], a file's stem as its words, says it is the project's
/// mark. Whole words only: `logout`, `silicon` and `markdown` say nothing.
fn name_score(words: &[String]) -> Option<i32> {
    NAMES.iter().filter(|(wanted, _)| has_words(words, wanted)).map(|(_, score)| *score).max()
}

/// [path] as a candidate under [project], or None when it is not a square
/// picture named as a logo or icon is.
fn candidate(project: &Path, path: &Path, depth: usize, siblings: usize) -> Option<Candidate> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    if !["png", "svg", "jpg", "jpeg", "webp"].contains(&ext.as_str()) {
        return None;
    }
    let named = words(path.file_stem()?.to_str()?);
    let stem = path.file_stem()?.to_str()?.to_lowercase();
    let parent = path.parent()?.file_name()?.to_str()?.to_lowercase();
    let in_brand_dir = ["logo", "logos", "brand", "branding"].contains(&parent.as_str());
    let mut score = match (name_score(&named), in_brand_dir) {
        (Some(score), true) => score + 10,
        (Some(score), false) => score,
        (None, true) => 20,
        (None, false) => return None,
    };
    // Nothing [set] would refuse is offered: an SVG is kept whole, so it has the smaller limit.
    let bytes = fs::metadata(path).ok()?.len();
    let most = if ext == "svg" { MAX_SVG_BYTES } else { 4 * 1024 * 1024 };
    if !(100..=most).contains(&bytes) {
        return None;
    }
    let (width, height) = size_of(path)?;
    if !is_square(width, height) {
        return None;
    }
    let short = width.min(height);
    score += match (ext.as_str(), short) {
        ("svg", _) => 20,
        (_, 0..=31) => return None,
        (_, 32..=63) => -10,
        (_, 64..=127) => 6,
        (_, 128..=1024) => 20,
        _ => 10,
    };
    // One of a set of interface icons, not the project's own.
    if siblings > 12 && !has_words(&named, &["logo"]) && !has_words(&named, &["logomark"]) {
        score -= 30;
    }
    let project_name = project.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_lowercase();
    let plain = |s: &str| s.chars().filter(char::is_ascii_alphanumeric).collect::<String>();
    if project_name.len() > 2 && plain(&stem).contains(&plain(&project_name)) {
        score += 10;
    }
    score -= 3 * depth as i32;
    let below = path.strip_prefix(project).ok()?;
    let shown = Path::new(project.file_name()?).join(below).to_string_lossy().replace('\\', "/");
    Some(Candidate { path: path.to_path_buf(), shown, width, height, score })
}

/// Looks through [dir], under [project], for candidates. [others] are the
/// folders scanned in their own right, which are not gone into from here.
fn scan(project: &Path, dir: &Path, depth: usize, others: &[PathBuf], budget: &mut usize, out: &mut Vec<Candidate>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let entries: Vec<_> = entries.flatten().collect();
    let is_picture =
        |p: &Path| p.extension().and_then(|e| e.to_str()).is_some_and(|e| ["png", "svg", "jpg", "jpeg", "webp"].contains(&e.to_lowercase().as_str()));
    let siblings = entries.iter().filter(|e| is_picture(&e.path())).count();
    for entry in entries {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            // A dot folder is tooling's, but `.github` often holds the readme's logo.
            let hidden = name.starts_with('.') && name != ".github";
            // A project of its own is scanned as one, not again from the root that holds it.
            let scanned_alone = others.iter().any(|other| other == &path);
            if depth < MAX_DEPTH && !hidden && !scanned_alone && !SKIPPED_DIRS.contains(&name.as_str()) {
                scan(project, &path, depth + 1, others, budget, out);
            }
        } else if kind.is_file() {
            out.extend(candidate(project, &path, depth, siblings));
        }
    }
}

/// The files in [folders] that could be the icon, the likeliest first.
pub fn candidates(folders: &[String]) -> Vec<Candidate> {
    let mut found = Vec::new();
    let mut budget = MAX_ENTRIES;
    // Each folder as the disk names it, so one inside another is known when the walk reaches it.
    let projects: Vec<PathBuf> = folders.iter().map(|f| fs::canonicalize(f).unwrap_or_else(|_| PathBuf::from(f))).collect();
    for project in &projects {
        if project.file_name().is_some() {
            scan(project, project, 0, &projects, &mut budget, &mut found);
        }
    }
    found.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.shown.cmp(&b.shown)));
    // A folder listed twice, or reached by two ways, offers each file once: its best-ranked telling.
    let mut seen = std::collections::HashSet::new();
    found.retain(|c| seen.insert(fs::canonicalize(&c.path).unwrap_or_else(|_| c.path.clone())));
    found
}

fn prompt(shown: &[Candidate]) -> String {
    let list: Vec<String> = shown
        .iter()
        .enumerate()
        .map(|(at, c)| {
            let kind = c.path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
            format!("{}. {} ({}x{}, {kind})", at + 1, c.shown, c.width, c.height)
        })
        .collect();
    PICK.replace(CANDIDATES_SLOT, &list.join("\n"))
}

/// What the quick model picked of [count] files: `Some(None)` is its "none
/// of these", and None is a reply with no number in range.
fn parse_pick(reply: &str, count: usize) -> Option<Option<usize>> {
    let number = Regex::new(r"\d+").unwrap().find(reply)?.as_str().parse::<usize>().ok()?;
    match number {
        0 => Some(None),
        n if n <= count => Some(Some(n - 1)),
        _ => None,
    }
}

/// Finds the icon in [folders] and makes it the workspace's. The quick
/// model picks among the best-ranked files by their paths; with no harness,
/// no answer in time or a reply that is no pick, the top-ranked one is taken.
/// A pick that cannot be made the icon gives way to the next-ranked file.
pub fn find(data_root: &Path, workspace: &Path, folders: &[String], cwd: &Path) -> Result<(), WsError> {
    let mut found = candidates(folders);
    found.truncate(SHOWN);
    if found.is_empty() {
        return Err(refuse("no square logo or icon was found in this workspace's projects"));
    }
    let picked = match found.len() {
        1 => Some(0),
        count => crate::quick_model::pick(None)
            .map(|pick| pick.on_account(data_root, Some(workspace)))
            .and_then(|pick| crate::quick_model::run(&pick, &prompt(&found), cwd, "workspace-icon"))
            .and_then(|reply| parse_pick(&reply, count))
            .unwrap_or(Some(0)),
    };
    let Some(at) = picked else {
        return Err(refuse("none of the pictures in this workspace's projects looks like its logo"));
    };
    // The scan reads only a picture's head, so the pick may yet not decode: the rest follow in rank.
    let in_turn = std::iter::once(at).chain((0..found.len()).filter(|other| *other != at));
    let mut refusal = None;
    for at in in_turn {
        match set(workspace, &found[at].path) {
            Ok(()) => return Ok(()),
            Err(why) => refusal = refusal.or(Some(why)),
        }
    }
    Err(refusal.unwrap_or_else(|| refuse("no picture in this workspace's projects could be made its icon")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(stem: &str) -> Option<i32> {
        name_score(&words(stem))
    }

    #[test]
    fn a_name_counts_only_as_whole_words() {
        for stem in ["logo", "Logo", "app-logo", "logo192", "logo_dark", "acmeLogo"] {
            assert_eq!(score(stem), Some(50), "{stem}");
        }
        for stem in ["app-icon", "app_icon", "AppIcon", "appicon", "App Icon"] {
            assert_eq!(score(stem), Some(46), "{stem}");
        }
        assert_eq!(score("apple-touch-icon"), Some(44));
        assert_eq!(score("android-chrome-512x512"), Some(42));
        assert_eq!(score("ic_launcher"), Some(42));
        assert_eq!(score("icon-512"), Some(40));
        assert_eq!(score("favicon-32x32"), Some(30));
        assert_eq!(score("commandslate-mark-1024"), Some(26));
        // A word that only holds one of the names is an interface glyph or a person, not the mark.
        for stem in ["logout", "catalogo", "silicon", "lexicon", "brandon", "markdown", "bookmark", "iconography"] {
            assert_eq!(score(stem), None, "{stem}");
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-workspace-icon-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn png_url(width: u32, height: u32) -> String {
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(width, height).write_to(&mut out, ImageFormat::Png).unwrap();
        format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
    }

    #[test]
    fn a_data_url_from_the_source_becomes_the_icon_and_empty_clears_it() {
        let dir = scratch("data-url");
        let url = png_url(64, 64);
        set_from_data_url(&dir, &url).unwrap();
        assert!(data_url(&dir).is_some_and(|got| got.starts_with("data:image/png;base64,")));
        assert!(!dir.join(".icon-incoming.png").exists());

        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>"#;
        let svg_url = format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(svg));
        set_from_data_url(&dir, &svg_url).unwrap();
        assert_eq!(data_url(&dir).as_deref(), Some(svg_url.as_str()));
        assert!(!dir.join(RASTER).exists());

        set_from_data_url(&dir, "").unwrap();
        assert_eq!(data_url(&dir), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_data_url_is_held_to_the_icon_checks() {
        let dir = scratch("data-url-refused");
        assert!(set_from_data_url(&dir, &png_url(64, 32)).is_err());
        assert!(set_from_data_url(&dir, "data:text/html;base64,PGI+").is_err());
        assert!(set_from_data_url(&dir, "data:image/png;base64,!!!").is_err());
        assert_eq!(data_url(&dir), None);
        assert!(!dir.join(".icon-incoming.png").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn square_is_judged_without_overflow() {
        assert!(is_square(512, 512));
        assert!(is_square(512, 511));
        assert!(!is_square(400, 200));
        assert!(!is_square(0, 0));
        assert!(is_square(u32::MAX, u32::MAX));
        assert!(!is_square(u32::MAX, 10));
        assert!(!is_square(99_999_999, 10));
    }
}
