//! Files sent between paired computers (files1): a file put into a
//! workspace's `dropped/` folder (what a chat attaches) or into a thread's
//! checkout, and a file read out of a checkout, each in pieces so no frame
//! nears the wire's cap.
//!
//! Every path a checkout write or read names goes through the checkout rules
//! of `link_thread_work`: relative, no `..`, nothing hidden, and never through
//! a link to outside the checkout.

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::link_thread_work::{fit_relative_path, is_inside, real, resolve_inside_checkout, HIDDEN_NAMES};

/// The most one piece carries: 4 MiB, about 5.6 MB as base64.
pub const MAX_PIECE_BYTES: usize = 4 * 1024 * 1024;

/// The workspace folder chat attachments go in, as `thread_chat`'s.
pub const DROPPED: &str = "dropped";

const MAX_NAME: usize = 120;

/// [raw] as one file name safe on every platform: its last path part,
/// without control characters, characters Windows refuses, or leading dots
/// and trailing dots and spaces; "file" when nothing is left. Long names keep
/// their extension. As the client's `safeDropName`.
pub fn safe_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let kept: String = last.chars().filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')).collect();
    let mut name =
        kept.trim_start_matches(|c: char| c == '.' || c.is_whitespace()).trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    if name.is_empty() {
        return "file".into();
    }
    let stem = name.split('.').next().unwrap_or_default().to_ascii_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        name = format!("_{name}");
    }
    if name.chars().count() > MAX_NAME {
        let ext: String = extension(&name).chars().take(16).collect();
        let keep = MAX_NAME - ext.chars().count();
        name = name.chars().take(keep).collect::<String>() + &ext;
    }
    name
}

/// `.ext` of [name], or empty.
fn extension(name: &str) -> &str {
    match name.rfind('.') {
        Some(at) if at > 0 => &name[at..],
        _ => "",
    }
}

/// [name] with ` 2`, ` 3`, ... before its extension, for the [n]th try.
fn numbered(name: &str, n: u32) -> String {
    if n == 1 {
        return name.into();
    }
    let ext = extension(name);
    format!("{} {n}{ext}", &name[..name.len() - ext.len()])
}

/// One piece of a file into [workspace]'s `dropped/`. The first (offset 0)
/// makes a new file named after [name], never over one there; the rest
/// append to [name], the name the first took, where it ended. Answers the
/// file's path, its name and its size so far.
pub fn put_dropped(workspace: &Path, name: &str, offset: u64, bytes: &[u8]) -> Result<(PathBuf, String, u64), String> {
    let folder = workspace.join(DROPPED);
    fs::create_dir_all(&folder).map_err(|e| format!("could not make {DROPPED}/: {e}"))?;
    let safe = safe_name(name);
    if offset > 0 {
        if safe != name {
            return Err("name is not one putFile gave".into());
        }
        let file = folder.join(&safe);
        let size = append(&file, offset, bytes)?;
        return Ok((file, safe, size));
    }
    for n in 1..=1000 {
        let taken = numbered(&safe, n);
        let file = folder.join(&taken);
        match OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(mut f) => {
                f.write_all(bytes).map_err(|e| e.to_string())?;
                return Ok((file, taken, bytes.len() as u64));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("no free name in dropped/".into())
}

/// Appends [bytes] to [file] when it is [offset] long; answers its size.
fn append(file: &Path, offset: u64, bytes: &[u8]) -> Result<u64, String> {
    let meta = fs::symlink_metadata(file).map_err(|_| "no such file to add to".to_string())?;
    if !meta.is_file() {
        return Err("no such file to add to".into());
    }
    if meta.len() != offset {
        return Err(format!("the file is {} bytes, not {offset}", meta.len()));
    }
    let mut f = OpenOptions::new().append(true).open(file).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(offset + bytes.len() as u64)
}

/// One piece of [relative], a file in [checkout]. The first piece (offset 0)
/// makes the file, and the folders it is in, written over only with
/// [replace]; the rest append where it ended. Answers its size so far.
pub fn put_checkout(checkout: &str, relative: &str, replace: bool, offset: u64, bytes: &[u8]) -> Result<u64, String> {
    let rel = fit_relative_path(relative).filter(|r| !r.is_empty()).ok_or("path is not a file in the checkout")?;
    if rel.split('/').any(|s| HIDDEN_NAMES.contains(&s)) {
        return Err("path is not a file in the checkout".into());
    }
    let root = real(Path::new(checkout)).ok_or("the checkout is not there")?;
    let mut target = PathBuf::from(checkout);
    target.extend(rel.split('/'));
    // The deepest folder there now must be the checkout's, through any link.
    let parent = target.parent().ok_or("path is not a file in the checkout")?.to_path_buf();
    let mut existing = parent.clone();
    while !existing.exists() {
        existing = existing.parent().ok_or("path is not a file in the checkout")?.to_path_buf();
    }
    if !real(&existing).is_some_and(|r| is_inside(&root, &r)) {
        return Err("path is not a file in the checkout".into());
    }
    if fs::symlink_metadata(&target).is_ok() && resolve_inside_checkout(checkout, &rel).is_none() {
        return Err("path is not a file in the checkout".into());
    }
    if offset > 0 {
        return append(&target, offset, bytes);
    }
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    if !real(&parent).is_some_and(|r| is_inside(&root, &r)) {
        return Err("path is not a file in the checkout".into());
    }
    let there = fs::symlink_metadata(&target).ok();
    if there.as_ref().is_some_and(|m| !m.is_file() && !m.file_type().is_symlink()) {
        return Err("a folder is there".into());
    }
    if there.is_some() && !replace {
        return Err("a file is there already".into());
    }
    let mut f = OpenOptions::new().write(true).create(true).truncate(true).open(&target).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(bytes.len() as u64)
}

/// Whether [target], a real path links led to, is outside [root] or one of
/// the names a path into it may not have: a link opens no way to them.
fn leads_to_hidden(root: &Path, target: &Path) -> bool {
    let hidden = |part: &std::ffi::OsStr| HIDDEN_NAMES.iter().any(|h| part.to_string_lossy().eq_ignore_ascii_case(h));
    target.strip_prefix(root).map_or(true, |within| within.iter().any(hidden))
}

/// What a write refused because the file is not the one that was read says.
pub const CHANGED: &str = "the file has changed since it was read";

/// Writes [bytes] over [relative], a file in [checkout], only while what is
/// there has the SHA-256 [expect] (fedit1). Written beside it and renamed over
/// it, so nobody meets half a file; a link stays a link, and the file keeps
/// its mode. Answers its size.
pub fn save_checkout(checkout: &str, relative: &str, expect: &str, bytes: &[u8]) -> Result<u64, String> {
    let outside = || "path is not a file in the checkout".to_string();
    let find = || -> Result<PathBuf, String> {
        let named = resolve_inside_checkout(checkout, relative).ok_or(CHANGED)?;
        let (root, target) = (real(Path::new(checkout)).ok_or_else(outside)?, real(&named).ok_or(CHANGED)?);
        if leads_to_hidden(&root, &target) || !target.is_file() {
            return Err(outside());
        }
        Ok(target)
    };
    if fit_relative_path(relative).filter(|r| !r.is_empty()).is_none() {
        return Err(outside());
    }
    let unchanged = |file: &Path| -> Result<(), String> {
        let now = fs::read(file).map_err(|e| e.to_string())?;
        let hash: String = Sha256::digest(&now).iter().map(|b| format!("{b:02x}")).collect();
        if hash == expect.to_ascii_lowercase() {
            Ok(())
        } else {
            Err(CHANGED.into())
        }
    };
    let target = find()?;
    unchanged(&target)?;
    // Opened to write, not written: a file its owner made read-only stays as it is.
    let mode = OpenOptions::new().write(true).open(&target).and_then(|f| f.metadata()).map_err(|e| e.to_string())?.permissions();
    let name = target.file_name().ok_or_else(outside)?.to_string_lossy().into_owned();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let part = target.with_file_name(format!(".{name}.{}-{stamp}.part", std::process::id()));
    let written = (|| {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&part).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.set_permissions(mode).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        // An agent may have written it, or moved a folder, while the part was.
        if find()? != target {
            return Err(CHANGED.to_string());
        }
        unchanged(&target)?;
        fs::rename(&part, &target).map_err(|e| e.to_string())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&part);
    }
    written.map(|()| bytes.len() as u64)
}

/// A piece of [relative], a file in [checkout], from [offset]: the file's
/// size and at most [MAX_PIECE_BYTES] of it.
pub fn get_checkout(checkout: &str, relative: &str, offset: u64) -> Result<(u64, Vec<u8>), String> {
    let target = fit_relative_path(relative)
        .filter(|r| !r.is_empty())
        .and_then(|r| resolve_inside_checkout(checkout, &r))
        .filter(|t| t.is_file())
        .filter(|t| real(Path::new(checkout)).zip(real(t)).is_some_and(|(root, real)| !leads_to_hidden(&root, &real)))
        .ok_or("no such file in the checkout")?;
    let mut f = fs::File::open(&target).map_err(|e| e.to_string())?;
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    if offset >= size {
        return Ok((size, Vec::new()));
    }
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut piece = Vec::with_capacity(MAX_PIECE_BYTES.min((size - offset) as usize));
    f.take(MAX_PIECE_BYTES as u64).read_to_end(&mut piece).map_err(|e| e.to_string())?;
    Ok((size, piece))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-files-{}-{}", std::process::id(), rand_suffix()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn rand_suffix() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }

    #[test]
    fn names_are_one_safe_part() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("C:\\x\\a<b>.txt"), "ab.txt");
        assert_eq!(safe_name("..."), "file");
        assert_eq!(safe_name(".env"), "env");
        assert_eq!(safe_name("con.txt"), "_con.txt");
        assert_eq!(safe_name(&format!("{}.png", "a".repeat(200))).chars().count(), MAX_NAME);
    }

    #[test]
    fn a_dropped_file_takes_a_free_name_and_grows_in_pieces() {
        let ws = temp();
        let (path, name, size) = put_dropped(&ws, "shot.png", 0, b"abc").unwrap();
        assert_eq!((name.as_str(), size), ("shot.png", 3));
        let (_, again, _) = put_dropped(&ws, "shot.png", 0, b"x").unwrap();
        assert_eq!(again, "shot 2.png");
        assert_eq!(put_dropped(&ws, "shot.png", 3, b"def").unwrap().2, 6);
        assert_eq!(fs::read(&path).unwrap(), b"abcdef");
        assert!(put_dropped(&ws, "shot.png", 3, b"g").is_err(), "a piece not where the file ends is refused");
        assert!(put_dropped(&ws, "../shot.png", 6, b"g").is_err(), "the rest name the file as it was given");
        fs::remove_dir_all(ws).unwrap();
    }

    #[test]
    fn a_checkout_file_stays_inside_and_is_replaced_only_when_asked() {
        let ws = temp();
        let checkout = ws.join("repo");
        fs::create_dir_all(&checkout).unwrap();
        let co = checkout.to_str().unwrap();
        assert_eq!(put_checkout(co, "docs/new/a.md", false, 0, b"hi").unwrap(), 2);
        assert_eq!(fs::read(checkout.join("docs/new/a.md")).unwrap(), b"hi");
        assert!(put_checkout(co, "docs/new/a.md", false, 0, b"no").is_err());
        assert_eq!(put_checkout(co, "docs/new/a.md", true, 0, b"yes").unwrap(), 3);
        assert_eq!(put_checkout(co, "docs/new/a.md", true, 3, b"!").unwrap(), 4);
        for bad in ["../out.txt", "/etc/x", ".git/config", "", "a/./b"] {
            assert!(put_checkout(co, bad, true, 0, b"x").is_err(), "{bad} is refused");
        }
        assert!(!ws.join("out.txt").exists());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&ws, checkout.join("away")).unwrap();
            assert!(put_checkout(co, "away/escaped.txt", true, 0, b"x").is_err());
            assert!(!ws.join("escaped.txt").exists());
            fs::create_dir_all(checkout.join(".git")).unwrap();
            fs::write(checkout.join(".git/config"), b"secret").unwrap();
            std::os::unix::fs::symlink(".git/config", checkout.join("notes.txt")).unwrap();
            assert!(get_checkout(co, "notes.txt", 0).is_err(), "a link opens no way to git's own files");
        }
        #[cfg(windows)]
        {
            fs::create_dir_all(checkout.join(".git")).unwrap();
            fs::write(checkout.join(".git/config"), b"secret").unwrap();
            assert!(get_checkout(co, ".GIT/config", 0).is_err(), "another case is the same folder");
        }
        let (size, piece) = get_checkout(co, "docs/new/a.md", 0).unwrap();
        assert_eq!((size, piece.as_slice()), (4, b"yes!".as_slice()));
        assert_eq!(get_checkout(co, "docs/new/a.md", 2).unwrap().1, b"s!");
        assert!(get_checkout(co, "docs/new/a.md", 9).unwrap().1.is_empty());
        assert!(get_checkout(co, "../repo/docs/new/a.md", 0).is_err());
        fs::remove_dir_all(ws).unwrap();
    }

    #[test]
    fn a_save_lands_only_on_the_file_that_was_read() {
        let hash = |bytes: &[u8]| Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
        let ws = temp();
        let checkout = ws.join("repo");
        fs::create_dir_all(checkout.join(".git")).unwrap();
        fs::write(checkout.join(".git/config"), b"kept").unwrap();
        let co = checkout.to_str().unwrap();
        let file = checkout.join("run.sh");
        fs::write(&file, b"old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(save_checkout(co, "run.sh", &hash(b"old"), b"newer").unwrap(), 5);
        assert_eq!(fs::read(&file).unwrap(), b"newer");
        assert_eq!(save_checkout(co, "run.sh", &hash(b"old"), b"lost").unwrap_err(), CHANGED);
        assert_eq!(fs::read(&file).unwrap(), b"newer");
        assert_eq!(save_checkout(co, "gone.sh", &hash(b"old"), b"x").unwrap_err(), CHANGED);
        assert!(!checkout.join("gone.sh").exists());
        for bad in ["../repo/run.sh", "", ".git/config"] {
            assert!(save_checkout(co, bad, &hash(b"kept"), b"x").is_err(), "{bad} is refused");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
            symlink("run.sh", checkout.join("link.sh")).unwrap();
            save_checkout(co, "link.sh", &hash(b"newer"), b"through").unwrap();
            assert!(fs::symlink_metadata(checkout.join("link.sh")).unwrap().is_symlink());
            assert_eq!(fs::read(&file).unwrap(), b"through");
            fs::write(ws.join("out.txt"), b"out").unwrap();
            symlink(ws.join("out.txt"), checkout.join("away.txt")).unwrap();
            assert!(save_checkout(co, "away.txt", &hash(b"out"), b"x").is_err());
            symlink(".git/config", checkout.join("inner")).unwrap();
            assert!(save_checkout(co, "inner", &hash(b"kept"), b"x").is_err());
            assert_eq!(fs::read(ws.join("out.txt")).unwrap(), b"out");
        }
        assert_eq!(fs::read(checkout.join(".git/config")).unwrap(), b"kept");
        assert!(!fs::read_dir(&checkout).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".part")));
        fs::remove_dir_all(ws).unwrap();
    }
}
