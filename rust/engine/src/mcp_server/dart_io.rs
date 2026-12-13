// File operations for the tools whose answer carries an error's text
// (`Error: $e`, or `Could not ...: $e`), each error worded in the
// `FileSystemException: <message>, path = '<path>' (OS Error: ...)` format
// agents are given.

use std::fs;
use std::io;
use std::path::Path;

/// `FileSystemException.toString` for [message] on [path] failing with [e].
pub fn fs_error(message: &str, path: &str, e: &io::Error) -> String {
    let code = e.raw_os_error();
    let class = match code {
        Some(2) => "PathNotFoundException",
        Some(1) | Some(13) => "PathAccessException",
        Some(17) => "PathExistsException",
        _ => match e.kind() {
            io::ErrorKind::NotFound => "PathNotFoundException",
            io::ErrorKind::PermissionDenied => "PathAccessException",
            io::ErrorKind::AlreadyExists => "PathExistsException",
            _ => "FileSystemException",
        },
    };
    match code {
        Some(code) => format!("{class}: {message}, path = '{path}' (OS Error: {}, errno = {code})", os_message(e)),
        None => format!("{class}: {message}, path = '{path}'"),
    }
}

/// The OS's words for [e], without Rust's `(os error N)`.
fn os_message(e: &io::Error) -> String {
    let text = e.to_string();
    match text.rfind(" (os error ") {
        Some(at) => text[..at].to_string(),
        None => text,
    }
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `Directory(path).create(recursive: true)`.
pub fn create_dir(path: &Path) -> Result<(), String> {
    match fs::metadata(path) {
        Ok(m) if m.is_dir() => return Ok(()),
        Ok(_) => {}
        Err(e) if e.raw_os_error() == Some(2) || e.raw_os_error() == Some(20) || e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(fs_error("Exists failed", &display(path), &e)),
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty() && *p != path) {
        create_dir(parent)?;
    }
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            if path.is_dir() {
                Ok(())
            } else {
                Err(fs_error("Creation failed", &display(path), &io::Error::from_raw_os_error(20)))
            }
        }
        Err(e) => Err(fs_error("Creation failed", &display(path), &e)),
    }
}

/// Writes [bytes] to [path], replacing it.
pub fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::write(path, bytes).map_err(|e| fs_error("Cannot open file", &display(path), &e))
}

/// `File(path).readAsString()`.
pub fn read_string(path: &Path) -> Result<String, String> {
    let bytes = read_bytes(path)?;
    String::from_utf8(bytes).map_err(|_| format!("FileSystemException: Failed to decode data using encoding 'utf-8', path = '{}'", display(path)))
}

/// `File(path).readAsBytes()`.
pub fn read_bytes(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| fs_error("Cannot open file", &display(path), &e))
}

/// `File(from).rename(to)`.
pub fn rename(from: &Path, to: &Path) -> Result<(), String> {
    fs::rename(from, to).map_err(|e| fs_error(&format!("Cannot rename file to '{}'", display(to)), &display(from), &e))
}

/// `File(path).delete()`.
pub fn delete(path: &Path) -> Result<(), String> {
    fs::remove_file(path).map_err(|e| fs_error("Cannot delete file", &display(path), &e))
}

/// `File(from).copy(to)`.
pub fn copy(from: &Path, to: &Path) -> Result<(), String> {
    fs::copy(from, to).map(|_| ()).map_err(|e| fs_error(&format!("Cannot copy file to '{}'", display(to)), &display(from), &e))
}

/// The parent made, a
/// temp file beside [file] written, then renamed over it.
pub fn write_atomically(file: &Path, text: &str) -> Result<(), String> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if let Some(parent) = file.parent() {
        create_dir(parent)?;
    }
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let tmp = std::path::PathBuf::from(format!("{}.tmp-{}-{seq}", display(file), std::process::id()));
    write(&tmp, text.as_bytes())?;
    if let Err(first) = rename(&tmp, file) {
        if !tmp.exists() {
            return Err(first);
        }
        if file.exists() {
            delete(file)?;
        }
        rename(&tmp, file)?;
    }
    Ok(())
}
