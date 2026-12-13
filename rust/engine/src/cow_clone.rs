//! Copy-on-write clones of a folder: a new worktree's `node_modules` or
//! `.dart_tool` taken from the main checkout's in well under a second and
//! almost no disk, the blocks shared until either side writes. macOS clones
//! the whole tree in one `clonefile(2)` (APFS); Linux reflinks each file
//! (`FICLONE`: Btrfs, XFS, bcachefs, ZFS 2.2+). A filesystem or platform that
//! cannot is reported, never answered with a plain full copy: the caller
//! installs instead. Nothing is ever linked back to the source.

use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloneError {
    /// Copy-on-write is not available here (the filesystem, another volume,
    /// the platform): the sentence says which.
    Unsupported(String),
    /// The clone began and failed; nothing was left at the destination.
    Failed(String),
}

/// [from] (a directory) cloned to [to], which must not exist yet. The tree
/// is cloned under a temporary name beside [to] and renamed into place, so
/// an interrupted clone never leaves a half folder that looks installed.
pub fn clone_tree(from: &Path, to: &Path) -> Result<(), CloneError> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(CloneError::Failed(format!("{} already exists", to.display())));
    }
    if !fs::symlink_metadata(from).is_ok_and(|m| m.is_dir()) {
        return Err(CloneError::Failed(format!("{} is not a folder", from.display())));
    }
    let parent = to.parent().ok_or_else(|| CloneError::Failed("no parent folder".into()))?;
    fs::create_dir_all(parent).map_err(|e| CloneError::Failed(e.to_string()))?;
    let temp = temp_beside(to);
    let _ = fs::remove_dir_all(&temp);
    let cloned = platform::clone(from, &temp).and_then(|()| fs::rename(&temp, to).map_err(|e| CloneError::Failed(e.to_string())));
    if cloned.is_err() {
        let _ = fs::remove_dir_all(&temp);
    }
    cloned
}

fn temp_beside(to: &Path) -> PathBuf {
    let leaf = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    to.with_file_name(format!(".{leaf}.cs-clone-{}", std::process::id()))
}

#[cfg(target_os = "macos")]
mod platform {
    use super::CloneError;
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// `<sys/clonefile.h>`: links inside the tree are cloned as links.
    const CLONE_NOFOLLOW: u32 = 0x0001;

    pub fn clone(from: &Path, to: &Path) -> Result<(), CloneError> {
        let c = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|e| CloneError::Failed(e.to_string()));
        let (src, dst) = (c(from)?, c(to)?);
        // SAFETY: both are NUL-terminated paths that outlive the call.
        if unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), CLONE_NOFOLLOW) } == 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        Err(match e.raw_os_error() {
            Some(libc::ENOTSUP) => CloneError::Unsupported("this volume has no copy-on-write clones (APFS has them)".into()),
            Some(libc::EXDEV) => CloneError::Unsupported("the worktree is on another volume than the main checkout".into()),
            _ => CloneError::Failed(e.to_string()),
        })
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::CloneError;
    use std::fs::{self, File, OpenOptions};
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::path::Path;

    /// `_IOW(0x94, 9, int)`, whose direction bits differ on these.
    #[cfg(any(target_arch = "mips", target_arch = "mips64", target_arch = "powerpc", target_arch = "powerpc64", target_arch = "sparc64"))]
    const FICLONE: u64 = 0x8004_9409;
    #[cfg(not(any(target_arch = "mips", target_arch = "mips64", target_arch = "powerpc", target_arch = "powerpc64", target_arch = "sparc64")))]
    const FICLONE: u64 = 0x4004_9409;

    fn failed(e: std::io::Error) -> CloneError {
        CloneError::Failed(e.to_string())
    }

    pub fn clone(from: &Path, to: &Path) -> Result<(), CloneError> {
        let parent = to.parent().unwrap_or(to);
        let (a, b) = (fs::metadata(from).map_err(failed)?, fs::metadata(parent).map_err(failed)?);
        if a.dev() != b.dev() {
            return Err(CloneError::Unsupported("the worktree is on another volume than the main checkout".into()));
        }
        clone_dir(from, to)
    }

    fn clone_dir(from: &Path, to: &Path) -> Result<(), CloneError> {
        fs::create_dir(to).map_err(failed)?;
        for entry in fs::read_dir(from).map_err(failed)? {
            let entry = entry.map_err(failed)?;
            let (src, dst) = (entry.path(), to.join(entry.file_name()));
            let kind = entry.file_type().map_err(failed)?;
            if kind.is_symlink() {
                std::os::unix::fs::symlink(fs::read_link(&src).map_err(failed)?, &dst).map_err(failed)?;
            } else if kind.is_dir() {
                clone_dir(&src, &dst)?;
            } else if kind.is_file() {
                clone_file(&src, &dst)?;
            }
        }
        let mode = fs::metadata(from).map_err(failed)?.permissions().mode();
        fs::set_permissions(to, fs::Permissions::from_mode(mode)).map_err(failed)
    }

    fn clone_file(from: &Path, to: &Path) -> Result<(), CloneError> {
        let src = File::open(from).map_err(failed)?;
        let meta = src.metadata().map_err(failed)?;
        let dst = OpenOptions::new().write(true).create_new(true).mode(meta.permissions().mode()).open(to).map_err(failed)?;
        // SAFETY: two open descriptors; FICLONE reads an int argument.
        if unsafe { libc::ioctl(dst.as_raw_fd(), FICLONE as _, src.as_raw_fd()) } == 0 {
            let _ = dst.set_modified(meta.modified().map_err(failed)?);
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        Err(match e.raw_os_error() {
            Some(libc::EOPNOTSUPP | libc::ENOTTY | libc::EINVAL | libc::ENOSYS | libc::EXDEV) => {
                CloneError::Unsupported("this filesystem has no reflink copies (Btrfs, XFS and bcachefs have them)".into())
            }
            _ => CloneError::Failed(e.to_string()),
        })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod platform {
    use super::CloneError;
    use std::path::Path;

    pub fn clone(_from: &Path, _to: &Path) -> Result<(), CloneError> {
        Err(CloneError::Unsupported("copy-on-write clones are not supported on this platform".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-cow-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_tree_is_cloned_whole_with_its_links_or_reported_unsupported() {
        let dir = scratch("tree");
        let from = dir.join("main").join("node_modules");
        fs::create_dir_all(from.join("pkg").join("bin")).unwrap();
        fs::write(from.join("pkg").join("index.js"), "module.exports = 1;\n").unwrap();
        fs::write(from.join("pkg").join("bin").join("cli.js"), "#!/usr/bin/env node\n").unwrap();
        #[cfg(unix)]
        {
            fs::create_dir_all(from.join(".bin")).unwrap();
            std::os::unix::fs::symlink("../pkg/bin/cli.js", from.join(".bin").join("cli")).unwrap();
        }
        let to = dir.join("wt").join("node_modules");
        match clone_tree(&from, &to) {
            Ok(()) => {
                assert_eq!(fs::read_to_string(to.join("pkg").join("index.js")).unwrap(), "module.exports = 1;\n");
                #[cfg(unix)]
                assert_eq!(fs::read_link(to.join(".bin").join("cli")).unwrap(), Path::new("../pkg/bin/cli.js"));
                // A clone, not a link: writing one side leaves the other.
                fs::write(to.join("pkg").join("index.js"), "changed").unwrap();
                assert_eq!(fs::read_to_string(from.join("pkg").join("index.js")).unwrap(), "module.exports = 1;\n");
            }
            Err(CloneError::Unsupported(_)) => assert!(!to.exists(), "nothing is left behind"),
            Err(e) => panic!("{e:?}"),
        }
        assert!(!temp_beside(&to).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_existing_destination_is_never_overwritten() {
        let dir = scratch("exists");
        fs::create_dir_all(dir.join("a")).unwrap();
        fs::create_dir_all(dir.join("b")).unwrap();
        fs::write(dir.join("b").join("keep"), "x").unwrap();
        assert!(matches!(clone_tree(&dir.join("a"), &dir.join("b")), Err(CloneError::Failed(_))));
        assert!(dir.join("b").join("keep").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_boot_volume_on_a_mac_clones() {
        // The temp folder is on the boot (APFS) volume on every supported Mac.
        let dir = scratch("apfs");
        let from = dir.join("src");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("big"), vec![7u8; 8 * 1024 * 1024]).unwrap();
        clone_tree(&from, &dir.join("dst")).expect("APFS clones");
        assert_eq!(fs::read(dir.join("dst").join("big")).unwrap().len(), 8 * 1024 * 1024);
        let _ = fs::remove_dir_all(&dir);
    }
}
