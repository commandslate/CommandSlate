//! Copy-on-write clones of a folder: a new worktree's `node_modules` or
//! `.dart_tool` taken from the main checkout's in well under a second and
//! almost no disk, the blocks shared until either side writes. macOS clones
//! the whole tree in one `clonefile(2)` (APFS); Linux reflinks each file
//! (`FICLONE`: Btrfs, XFS, bcachefs, ZFS 2.2+); Windows shares each file's
//! blocks (`FSCTL_DUPLICATE_EXTENTS_TO_FILE`: ReFS, so a Dev Drive). A
//! filesystem or platform that cannot is reported, never answered with a
//! plain full copy: the caller installs instead. Nothing is ever linked back
//! to the source: a Windows link holding the main checkout's path is pointed
//! at the worktree's.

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

/// Where a clone ends up, for the links in it that hold absolute paths.
/// Only Windows reads it: its package managers make such links.
#[cfg_attr(not(windows), allow(dead_code))]
struct Place<'a> {
    /// The cloned folder's final path, not the temporary one.
    to: &'a Path,
    /// The main checkout's root; a link into it leads to the same place in
    /// [worktree] instead.
    main: &'a Path,
    worktree: &'a Path,
}

/// [from] (a directory) cloned to [to], which must not exist yet.
pub fn clone_tree(from: &Path, to: &Path) -> Result<(), CloneError> {
    clone_in_checkout(from, to, from, to)
}

/// [from], a folder of the checkout at [main], cloned to [to], the same
/// folder of the one at [worktree], which must not exist yet.
pub fn clone_in_checkout(from: &Path, to: &Path, main: &Path, worktree: &Path) -> Result<(), CloneError> {
    into_place(from, to, |temp| platform::clone(from, temp, &Place { to, main, worktree }))
}

/// The tree is cloned by [clone] under a temporary name beside [to] and
/// renamed into place, so an interrupted clone never leaves a half folder
/// that looks installed.
fn into_place(from: &Path, to: &Path, clone: impl FnOnce(&Path) -> Result<(), CloneError>) -> Result<(), CloneError> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(CloneError::Failed(format!("{} already exists", to.display())));
    }
    if !fs::symlink_metadata(from).is_ok_and(|m| m.is_dir()) {
        return Err(CloneError::Failed(format!("{} is not a folder", from.display())));
    }
    let parent = to.parent().ok_or_else(|| CloneError::Failed("no parent folder".into()))?;
    fs::create_dir_all(parent).map_err(|e| CloneError::Failed(e.to_string()))?;
    let temp = temp_beside(to);
    remove_tree(&temp);
    let cloned = clone(&temp).and_then(|()| fs::rename(&temp, to).map_err(|e| CloneError::Failed(e.to_string())));
    if cloned.is_err() {
        remove_tree(&temp);
    }
    cloned
}

#[cfg(windows)]
use platform::remove_tree;

#[cfg(not(windows))]
fn remove_tree(dir: &Path) {
    let _ = fs::remove_dir_all(dir);
}

fn temp_beside(to: &Path) -> PathBuf {
    let leaf = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    to.with_file_name(format!(".{leaf}.cs-clone-{}", std::process::id()))
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{CloneError, Place};
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// `<sys/clonefile.h>`: links inside the tree are cloned as links.
    const CLONE_NOFOLLOW: u32 = 0x0001;

    pub fn clone(from: &Path, to: &Path, _: &Place) -> Result<(), CloneError> {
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
    use super::{CloneError, Place};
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

    pub fn clone(from: &Path, to: &Path, _: &Place) -> Result<(), CloneError> {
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

#[cfg(windows)]
#[path = "cow_clone/windows.rs"]
mod platform;

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod platform {
    use super::{CloneError, Place};
    use std::path::Path;

    pub fn clone(_from: &Path, _to: &Path, _: &Place) -> Result<(), CloneError> {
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

    /// A main checkout and a worktree, each with `packages/core`, and the main
    /// one's `node_modules`. The links are cloned as on ReFS and the files
    /// copied, so this runs on any volume.
    #[cfg(windows)]
    fn clone_links(dir: &Path, link: impl Fn(&Path, &Path)) -> (PathBuf, PathBuf, Result<(), CloneError>) {
        let (main, worktree) = (dir.join("main"), dir.join("wt"));
        for root in [&main, &worktree] {
            fs::create_dir_all(root.join("packages").join("core")).unwrap();
        }
        let (from, to) = (main.join("node_modules"), worktree.join("node_modules"));
        fs::create_dir_all(from.join("a")).unwrap();
        fs::write(from.join("a").join("index.js"), "main's").unwrap();
        link(&main, &from);
        let place = Place { to: &to, main: &main, worktree: &worktree };
        let done = into_place(&from, &to, |temp| {
            platform::clone_with(&from, temp, &place, |a, b| fs::copy(a, b).map(drop).map_err(|e| CloneError::Failed(e.to_string())))
        });
        assert!(!temp_beside(&to).exists(), "no temporary folder is left");
        assert_eq!(fs::read_to_string(from.join("a").join("index.js")).unwrap(), "main's", "the main checkout is untouched");
        (main, worktree, done)
    }

    #[cfg(windows)]
    fn junction(link: &Path, target: &Path) {
        let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(link).arg(target).output().unwrap();
        assert!(made.status.success(), "{made:?}");
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_into_the_main_checkout_leads_to_the_worktree() {
        let dir = scratch("junction");
        let (_, worktree, done) = clone_links(&dir, |main, tree| {
            junction(&tree.join("b"), &tree.join("a"));
            junction(&tree.join("core"), &main.join("packages").join("core"));
            // Spelled so that only following it shows where it leads.
            junction(&dir.join("alias"), main);
            junction(&tree.join("c"), &dir.join("alias").join("node_modules").join("a"));
        });
        assert_eq!(done, Ok(()));
        let (tree, real) = (worktree.join("node_modules"), fs::canonicalize(&worktree).unwrap());
        for (link, target) in [("b", "node_modules/a"), ("c", "node_modules/a"), ("core", "packages/core")] {
            let link = tree.join(link);
            assert!(fs::symlink_metadata(&link).unwrap().is_symlink(), "a link, not a copy of what is behind it");
            assert_eq!(fs::canonicalize(&link).unwrap(), real.join(Path::new(target).components().collect::<PathBuf>()));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_clone_that_fails_is_removed_without_following_its_junctions() {
        let dir = scratch("junction-fails");
        let outside = dir.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("keep"), "x").unwrap();
        let (_, worktree, done) = clone_links(&dir, |main, tree| {
            // Read in name order: both are in the temporary folder by the time the last one fails.
            junction(&tree.join("b"), &outside);
            fs::write(tree.join("read-only"), "").unwrap();
            let mut permissions = fs::metadata(tree.join("read-only")).unwrap().permissions();
            permissions.set_readonly(true);
            fs::set_permissions(tree.join("read-only"), permissions).unwrap();
            fs::create_dir_all(main.join("untracked")).unwrap();
            junction(&tree.join("z"), &main.join("untracked"));
        });
        assert!(matches!(done, Err(CloneError::Failed(_))), "the worktree has no such folder: {done:?}");
        assert!(!worktree.join("node_modules").exists());
        assert!(outside.join("keep").exists());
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
