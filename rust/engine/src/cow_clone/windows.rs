//! Windows: each file's blocks are shared with `FSCTL_DUPLICATE_EXTENTS_TO_FILE`
//! (ReFS, a Dev Drive included), never `CopyFile`, which may copy in full
//! without saying so. A link is made again as a link, and one whose target is
//! in the main checkout is pointed at the same place in the worktree:
//! junctions, npm's and some of pnpm's, always hold an absolute target. A link
//! that cannot be made again safely fails the clone.
//!
//! Limits of block cloning, from
//! <https://learn.microsoft.com/en-us/windows/win32/fileio/block-cloning>:
//! whole clusters, under 4 GB a call, within the destination's size, both
//! files alike in integrity streams, and a sparse source's copy sparse too.

use super::{CloneError, Place};
use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::{symlink_dir, symlink_file, MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};

const FSCTL_DUPLICATE_EXTENTS_TO_FILE: u32 = 0x0009_8344;
const FSCTL_GET_INTEGRITY_INFORMATION: u32 = 0x0009_027C;
const FSCTL_SET_INTEGRITY_INFORMATION: u32 = 0x0009_C280;
const FSCTL_SET_SPARSE: u32 = 0x0009_00C4;
const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00A8;
const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;

const FILE_SUPPORTS_BLOCK_REFCOUNTING: u32 = 0x0800_0000;
const FILE_ID_INFO: i32 = 18;

const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_SPARSE_FILE: u32 = 0x200;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FILE_ATTRIBUTE_ENCRYPTED: u32 = 0x4000;

const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
const GENERIC_WRITE: u32 = 0x4000_0000;
/// Opens a folder, and a link itself rather than what it points to.
const OPEN_AS_IS: u32 = 0x0200_0000 | 0x0020_0000;

const TAG_JUNCTION: u32 = 0xA000_0003;
const TAG_SYMLINK: u32 = 0xA000_000C;
const SYMLINK_RELATIVE: u32 = 1;
const MAX_REPARSE: usize = 16 * 1024;

/// A multiple of every cluster size, well under the 4 GB a call may clone.
const CHUNK: u64 = 1 << 30;

#[repr(C)]
struct DuplicateExtents {
    source: *mut c_void,
    source_offset: i64,
    target_offset: i64,
    bytes: i64,
}

#[repr(C)]
#[derive(Default)]
struct Integrity {
    algorithm: u16,
    reserved: u16,
    flags: u32,
    chunk: u32,
    cluster: u32,
}

#[repr(C)]
#[derive(Default)]
struct FileIdInfo {
    volume: u64,
    file: [u8; 16],
}

#[link(name = "kernel32")]
extern "system" {
    fn DeviceIoControl(
        device: *mut c_void,
        code: u32,
        input: *const c_void,
        input_size: u32,
        output: *mut c_void,
        output_size: u32,
        returned: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn GetFileInformationByHandleEx(file: *mut c_void, class: i32, info: *mut c_void, size: u32) -> i32;
    fn GetVolumeInformationByHandleW(
        file: *mut c_void,
        name: *mut u16,
        name_size: u32,
        serial: *mut u32,
        max_component: *mut u32,
        flags: *mut u32,
        fs_name: *mut u16,
        fs_name_size: u32,
    ) -> i32;
}

fn failed(at: &Path, e: impl std::fmt::Display) -> CloneError {
    CloneError::Failed(format!("{}: {e}", at.display()))
}

fn control(file: &File, code: u32, input: &[u8], output: &mut [u8]) -> io::Result<usize> {
    let mut returned = 0u32;
    // SAFETY: an open handle, and two buffers passed with their own lengths.
    let ok = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            code,
            input.as_ptr().cast(),
            input.len() as u32,
            output.as_mut_ptr().cast(),
            output.len() as u32,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(returned as usize)
    }
}

/// [path] itself, a folder or a link included, open for [access].
fn open_as_is(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new().access_mode(access).custom_flags(OPEN_AS_IS).open(path)
}

/// Clones one file: [clone_file], or a test's stand-in.
pub type CloneFile = fn(&Path, &Path) -> Result<(), CloneError>;

pub fn clone(from: &Path, to: &Path, place: &Place) -> Result<(), CloneError> {
    can_clone(from, to.parent().unwrap_or(to))?;
    clone_with(from, to, place, clone_file)
}

/// [from] and the folder [beside] are on one volume, and it shares blocks.
fn can_clone(from: &Path, beside: &Path) -> Result<(), CloneError> {
    let volume = |path: &Path| -> Result<(u64, u32), CloneError> {
        // Links followed: the volume is the one the folder really is on.
        let dir = OpenOptions::new().access_mode(0).custom_flags(0x0200_0000).open(path).map_err(|e| failed(path, e))?;
        let (mut id, mut flags) = (FileIdInfo::default(), 0u32);
        let null = std::ptr::null_mut();
        // SAFETY: an open handle; every buffer is this frame's own or absent.
        let known = unsafe {
            GetVolumeInformationByHandleW(dir.as_raw_handle(), null, 0, null.cast(), null.cast(), &mut flags, null, 0) != 0
                && GetFileInformationByHandleEx(
                    dir.as_raw_handle(),
                    FILE_ID_INFO,
                    (&mut id as *mut FileIdInfo).cast(),
                    std::mem::size_of::<FileIdInfo>() as u32,
                ) != 0
        };
        if !known {
            let why = format!("{} is on a volume that does not say whether it has copy-on-write clones", path.display());
            return Err(CloneError::Unsupported(why));
        }
        Ok((id.volume, flags))
    };
    let (source, flags) = volume(from)?;
    if flags & FILE_SUPPORTS_BLOCK_REFCOUNTING == 0 {
        return Err(CloneError::Unsupported("this volume has no copy-on-write clones (ReFS and Dev Drives have them)".into()));
    }
    if volume(beside)?.0 != source {
        return Err(CloneError::Unsupported("the worktree is on another volume than the main checkout".into()));
    }
    Ok(())
}

pub fn clone_with(from: &Path, to: &Path, place: &Place, file: CloneFile) -> Result<(), CloneError> {
    let links = Links::new(from, place)?;
    clone_dir(from, to, &links, file)
}

fn clone_dir(from: &Path, to: &Path, links: &Links, file: CloneFile) -> Result<(), CloneError> {
    fs::create_dir(to).map_err(|e| failed(to, e))?;
    for entry in fs::read_dir(from).map_err(|e| failed(from, e))? {
        let entry = entry.map_err(|e| failed(from, e))?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let attributes = entry.metadata().map_err(|e| failed(&src, e))?.file_attributes();
        if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            links.clone_link(&src, &dst, attributes & FILE_ATTRIBUTE_DIRECTORY != 0)?;
        } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
            clone_dir(&src, &dst, links, file)?;
        } else {
            file(&src, &dst)?;
        }
    }
    // Last, as making what is inside dates the folder.
    if let (Ok(modified), Ok(dir)) = (fs::metadata(from).and_then(|m| m.modified()), open_as_is(to, FILE_WRITE_ATTRIBUTES)) {
        let _ = dir.set_modified(modified);
    }
    Ok(())
}

fn integrity(file: &File) -> io::Result<Integrity> {
    let mut out = [0u8; 16];
    control(file, FSCTL_GET_INTEGRITY_INFORMATION, &[], &mut out)?;
    let u32_at = |i: usize| u32::from_le_bytes([out[i], out[i + 1], out[i + 2], out[i + 3]]);
    Ok(Integrity { algorithm: u16::from_le_bytes([out[0], out[1]]), reserved: 0, flags: u32_at(4), chunk: u32_at(8), cluster: u32_at(12) })
}

fn clone_file(from: &Path, to: &Path) -> Result<(), CloneError> {
    let at = |e: io::Error| failed(from, e);
    let src = File::open(from).map_err(at)?;
    let meta = src.metadata().map_err(at)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_ENCRYPTED != 0 {
        return Err(failed(from, "an encrypted file cannot share its blocks"));
    }
    let dst = OpenOptions::new().read(true).write(true).create_new(true).open(to).map_err(|e| failed(to, e))?;
    if meta.len() > 0 {
        share_blocks(&src, &dst, &meta).map_err(|e| match e.raw_os_error() {
            // ERROR_INVALID_FUNCTION, ERROR_NOT_SAME_DEVICE, ERROR_NOT_SUPPORTED
            Some(1 | 17 | 50) => CloneError::Unsupported("this volume refused a copy-on-write clone".into()),
            _ => at(e),
        })?;
    }
    dst.set_modified(meta.modified().map_err(at)?).map_err(at)?;
    if meta.permissions().readonly() {
        dst.set_permissions(meta.permissions()).map_err(at)?;
    }
    Ok(())
}

/// The empty [dst] given [src]'s size and blocks.
fn share_blocks(src: &File, dst: &File, meta: &fs::Metadata) -> io::Result<()> {
    let (have, want) = (integrity(dst)?, integrity(src)?);
    // Settable only while the file is empty.
    if (have.algorithm, have.flags) != (want.algorithm, want.flags) {
        let mut set = [0u8; 8];
        set[..2].copy_from_slice(&want.algorithm.to_le_bytes());
        set[4..].copy_from_slice(&want.flags.to_le_bytes());
        control(dst, FSCTL_SET_INTEGRITY_INFORMATION, &set, &mut [])?;
    }
    if meta.file_attributes() & FILE_ATTRIBUTE_SPARSE_FILE != 0 {
        control(dst, FSCTL_SET_SPARSE, &[], &mut [])?;
    }
    dst.set_len(meta.len())?;
    let cluster = u64::from(want.cluster);
    if cluster == 0 || CHUNK % cluster != 0 {
        return Err(io::Error::other("the volume gave no usable cluster size"));
    }
    // The last cluster is cloned whole; the file's size still ends it.
    let end = meta.len().div_ceil(cluster) * cluster;
    let mut offset = 0;
    while offset < end {
        let bytes = CHUNK.min(end - offset);
        let range = DuplicateExtents { source: src.as_raw_handle(), source_offset: offset as i64, target_offset: offset as i64, bytes: bytes as i64 };
        // SAFETY: a plain struct with no padding, read as its own bytes.
        let input = unsafe { std::slice::from_raw_parts((&range as *const DuplicateExtents).cast(), std::mem::size_of_val(&range)) };
        control(dst, FSCTL_DUPLICATE_EXTENTS_TO_FILE, input, &mut [])?;
        offset += bytes;
    }
    Ok(())
}

/// A link as its reparse point has it.
enum Target {
    /// Followed from the link's own folder.
    Relative(String),
    /// `C:\...`
    Absolute { path: String, junction: bool },
}

/// Where links lead from the clone: the two checkouts, and the cloned folder
/// in them.
struct Links {
    from: PathBuf,
    /// The main checkout's root, as it was given and as it really is.
    main: [Vec<String>; 2],
    /// The worktree's root, as it really is.
    worktree: Vec<String>,
    /// The cloned folder, from either root.
    tree: Vec<String>,
}

/// [path] in its parts, `\\?\` dropped.
fn parts(path: &str) -> Vec<String> {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    path.split(['\\', '/']).filter(|p| !p.is_empty()).map(str::to_string).collect()
}

/// What follows [root] in [path], both in parts; None when it is elsewhere.
fn within<'a>(root: &[String], path: &'a [String]) -> Option<&'a [String]> {
    let same = |(a, b): (&String, &String)| a == b || a.to_lowercase() == b.to_lowercase();
    (path.len() >= root.len() && root.iter().zip(path).all(same)).then(|| &path[root.len()..])
}

/// [path] in parts with every link in it followed; its last part may not
/// exist yet.
fn real(path: &Path) -> Result<Vec<String>, CloneError> {
    let found = fs::canonicalize(path).or_else(|e| match (path.parent(), path.file_name()) {
        (Some(parent), Some(leaf)) => fs::canonicalize(parent).map(|p| p.join(leaf)),
        _ => Err(e),
    });
    let found = found.map_err(|e| failed(path, e))?;
    Ok(parts(found.to_str().ok_or_else(|| failed(path, "its name is not Unicode"))?))
}

impl Links {
    fn new(from: &Path, place: &Place) -> Result<Links, CloneError> {
        let main = real(place.main)?;
        let worktree = real(place.worktree)?;
        let (source, target) = (real(from)?, real(place.to)?);
        let tree = within(&main, &source).map(<[String]>::to_vec);
        let tree = tree.filter(|t| within(&worktree, &target).is_some_and(|w| w.len() == t.len() && within(t, w).is_some()));
        let Some(tree) = tree else {
            return Err(failed(from, "it is not at the same place in the main checkout and the worktree"));
        };
        let given = std::path::absolute(place.main).map_err(|e| failed(place.main, e))?;
        Ok(Links { from: from.to_path_buf(), main: [parts(&given.to_string_lossy()), main], worktree, tree })
    }

    fn clone_link(&self, src: &Path, dst: &Path, dir: bool) -> Result<(), CloneError> {
        let made = match read_link(src).map_err(|e| failed(src, e))? {
            Target::Relative(path) => {
                self.check_relative(src, &path)?;
                symlink(&path, dst, dir)
            }
            Target::Absolute { path, junction } => {
                let path = self.relocate(src, &path)?;
                if junction {
                    make_junction(&path, dst)
                } else {
                    symlink(&path, dst, dir)
                }
            }
        };
        made.map_err(|e| failed(src, format!("the link could not be made again: {e}")))
    }

    /// A relative target is kept as it is, so it must stay in the checkout
    /// all the way: past its root, the worktree has other neighbours.
    fn check_relative(&self, src: &Path, target: &str) -> Result<(), CloneError> {
        let leaves = || failed(src, "it links out of the checkout");
        if target.starts_with(['\\', '/']) || target.contains(':') {
            return Err(leaves());
        }
        let folder = src.parent().and_then(|p| p.strip_prefix(&self.from).ok()).and_then(Path::to_str);
        let mut at = self.tree.clone();
        at.extend(parts(folder.ok_or_else(|| failed(src, "its path is not Unicode"))?));
        for part in parts(target) {
            match part.as_str() {
                "." => {}
                ".." => drop(at.pop().ok_or_else(leaves)?),
                _ => at.push(part),
            }
        }
        self.in_worktree(src, &at).map(drop)
    }

    /// Where a link to the absolute [target] leads from the clone: the same
    /// place in the worktree when it is in the main checkout, however it is
    /// spelled, else [target] itself.
    fn relocate(&self, src: &Path, target: &str) -> Result<String, CloneError> {
        let named = parts(target);
        if !named.iter().any(|p| p == "." || p == "..") {
            if let Some(rest) = self.main.iter().find_map(|root| within(root, &named)) {
                return self.in_worktree(src, rest);
            }
        }
        // Another spelling, or a way back in through another link. One that
        // leads nowhere cannot be told from those.
        let found = fs::canonicalize(target).map_err(|e| failed(src, format!("it links to {target}: {e}")))?;
        let found = parts(found.to_str().ok_or_else(|| failed(src, "its target is not Unicode"))?);
        match within(&self.main[1], &found) {
            Some(rest) => self.in_worktree(src, rest),
            None => Ok(target.to_string()),
        }
    }

    /// [rest], from the checkout's root, in the worktree. Outside the cloned
    /// folder it must be there already, and not lead back to the main checkout.
    fn in_worktree(&self, src: &Path, rest: &[String]) -> Result<String, CloneError> {
        let path = [&self.worktree[..], rest].concat().join("\\");
        if within(&self.tree, rest).is_none() {
            let found = real_existing(&path).ok_or_else(|| failed(src, format!("it links to {path}, which the worktree does not have")))?;
            if within(&self.main[1], &found).is_some() && within(&self.worktree, &found).is_none() {
                return Err(failed(src, format!("{path} leads back to the main checkout")));
            }
        }
        Ok(path)
    }
}

fn real_existing(path: &str) -> Option<Vec<String>> {
    fs::canonicalize(path).ok()?.to_str().map(parts)
}

fn symlink(target: &str, link: &Path, dir: bool) -> io::Result<()> {
    if dir {
        symlink_dir(target, link)
    } else {
        symlink_file(target, link)
    }
}

/// The link at [path]. Any other reparse point (a mounted volume, a cloud
/// file) is an error, as is a target that is not on a lettered drive.
fn read_link(path: &Path) -> io::Result<Target> {
    let mut buffer = vec![0u8; MAX_REPARSE];
    let size = control(&open_as_is(path, 0)?, FSCTL_GET_REPARSE_POINT, &[], &mut buffer)?;
    buffer.truncate(size);
    let odd = || io::Error::other("it is not a link that can be made again");
    let u16_at = |i: usize| buffer.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).ok_or_else(odd);
    let u32_at = |i: usize| buffer.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(odd);
    // The header, four name offsets and lengths, a symlink's flags, the names.
    let (names, relative, junction) = match u32_at(0)? {
        TAG_JUNCTION => (16, false, true),
        TAG_SYMLINK => (20, u32_at(16)? & SYMLINK_RELATIVE != 0, false),
        _ => return Err(odd()),
    };
    let (start, length) = (names + usize::from(u16_at(8)?), usize::from(u16_at(10)?));
    let name = buffer.get(start..start + length).ok_or_else(odd)?;
    let name: Vec<u16> = name.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
    let name = String::from_utf16(&name).map_err(|_| odd())?;
    if relative {
        return Ok(Target::Relative(name));
    }
    let name = name.strip_prefix(r"\??\").unwrap_or(&name);
    let lettered = matches!(name.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic());
    if !lettered {
        return Err(odd());
    }
    Ok(Target::Absolute { path: name.to_string(), junction })
}

/// A junction at [link], which must not exist, to the absolute [target],
/// which need not yet.
fn make_junction(target: &str, link: &Path) -> io::Result<()> {
    fs::create_dir(link)?;
    let wide = |s: &str| s.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>();
    let (real, shown) = (wide(&format!(r"\??\{target}")), wide(target));
    // Both names end in a NUL their lengths leave out.
    let names = [&real[..], &[0, 0], &shown[..], &[0, 0]].concat();
    if names.len() + 16 > MAX_REPARSE {
        return Err(io::Error::other("its target is too long for a junction"));
    }
    let mut data = TAG_JUNCTION.to_le_bytes().to_vec();
    for n in [names.len() + 8, 0, 0, real.len(), real.len() + 2, shown.len()] {
        data.extend((n as u16).to_le_bytes());
    }
    data.extend(names);
    control(&open_as_is(link, GENERIC_WRITE)?, FSCTL_SET_REPARSE_POINT, &data, &mut []).map(drop)
}

/// [dir] deleted, its links as links, never what they lead to. The standard
/// library does this, but where the volume lacks POSIX deletes it stops at a
/// read-only file; those are then made writable first.
pub fn remove_tree(dir: &Path) {
    fn writable(dir: &Path) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
            if meta.is_dir() {
                writable(&entry.path());
            } else if meta.permissions().readonly() {
                let mut open = meta.permissions();
                open.set_readonly(false);
                let _ = fs::set_permissions(entry.path(), open);
            }
        }
    }
    let there = fs::symlink_metadata(dir).is_ok_and(|m| m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0);
    if fs::remove_dir_all(dir).is_err() && there {
        writable(dir);
        let _ = fs::remove_dir_all(dir);
    }
}
