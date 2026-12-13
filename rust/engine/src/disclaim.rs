// Disclaiming the engine's children, so macOS bills an agent, a shell or a
// build to itself in Activity Monitor and Battery rather than to CommandSlate
// (its "responsible" app, by default, for everything the app or engine starts).
//
// The engine runs each child through `cs-engine disclaim-exec -- <argv>`: the
// trampoline `posix_spawn`s the real command with `POSIX_SPAWN_SETEXEC` and
// `responsibility_spawnattrs_setdisclaim`, so it replaces itself and the pid,
// the PTY, the process group and the environment stay as the spawner set them.
// A trampoline rather than spawn attributes on each call site because
// portable-pty forks and execs itself.
//
// `responsibility_spawnattrs_setdisclaim` is undocumented libSystem API:
// it is looked up with `dlsym`, and without it the trampoline plain-execs.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// `cs-engine <TRAMPOLINE> -- <argv>`.
pub const TRAMPOLINE: &str = "disclaim-exec";

/// A test seam: set, the trampoline acts as if the symbol were missing. It is
/// removed from the environment before the exec.
pub const FORCE_FALLBACK_ENV: &str = "CS_DISCLAIM_FORCE_FALLBACK";

/// Whether a new child should be disclaimed: always on macOS, whatever a
/// stored `countChildEnergyAsApp` holds.
pub fn wanted() -> bool {
    cfg!(target_os = "macos")
}

/// The engine's own executable, when this process is the engine. A host of
/// the library (a test binary) has no trampoline mode, so it spawns plainly.
fn trampoline_exe() -> Option<PathBuf> {
    static EXE: OnceLock<Option<PathBuf>> = OnceLock::new();
    EXE.get_or_init(|| std::env::current_exe().ok().filter(|exe| exe.file_stem().and_then(|s| s.to_str()) == Some("cs-engine"))).clone()
}

/// `argv` rewritten to run through the trampoline when [wanted], else as is.
/// The first element is the program.
pub fn wrap_argv(argv: Vec<String>) -> Vec<String> {
    if argv.is_empty() || !wanted() {
        return argv;
    }
    let Some(exe) = trampoline_exe() else {
        return argv;
    };
    let mut out = Vec::with_capacity(argv.len() + 3);
    out.push(exe.to_string_lossy().into_owned());
    out.push(TRAMPOLINE.into());
    out.push("--".into());
    out.extend(argv);
    out
}

/// A `std::process::Command` for `program`, through the trampoline when
/// [wanted]. Arguments, environment, cwd and stdio go on as usual.
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let program = program.as_ref();
    if wanted() {
        if let Some(exe) = trampoline_exe() {
            let mut cmd = std::process::Command::new(exe);
            cmd.arg(TRAMPOLINE).arg("--").arg(program);
            return cmd;
        }
    }
    std::process::Command::new(program)
}

/// The executable `program` names, as a direct spawn would find it: a path
/// (relative to `cwd`) or a name on `path`, else on the engine's own PATH.
/// Lets a spawn through the trampoline still fail at spawn time for a
/// missing program, as a direct spawn does, rather than start and exit 127,
/// and hands the trampoline a path it need not search for.
pub fn resolve(program: &str, path: Option<&str>, cwd: &str) -> Option<PathBuf> {
    fn executable(p: &Path) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            p.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
        }
        #[cfg(not(unix))]
        {
            p.is_file()
        }
    }
    if program.contains('/') {
        let p = Path::new(program);
        let full = if p.is_relative() && !cwd.is_empty() { Path::new(cwd).join(p) } else { p.to_path_buf() };
        return executable(&full).then_some(full);
    }
    let own = std::env::var("PATH").unwrap_or_default();
    path.unwrap_or(&own).split(':').filter(|d| !d.is_empty()).map(|d| Path::new(d).join(program)).find(|p| executable(p))
}

/// The trampoline: `args` is what follows `disclaim-exec`. Returns only on
/// failure, with the exit code a shell gives (127 not found, 126 otherwise).
pub fn run_trampoline(args: &[String]) -> i32 {
    let argv: &[String] = match args.first().map(String::as_str) {
        Some("--") => &args[1..],
        _ => args,
    };
    if argv.is_empty() {
        eprintln!("usage: cs-engine {TRAMPOLINE} -- <command> [args]");
        return 2;
    }
    let force_fallback = std::env::var_os(FORCE_FALLBACK_ENV).is_some();
    std::env::remove_var(FORCE_FALLBACK_ENV);
    let err = exec(argv, force_fallback);
    eprintln!("cs-engine {TRAMPOLINE}: {}: {err}", argv[0]);
    if err.kind() == std::io::ErrorKind::NotFound {
        127
    } else {
        126
    }
}

#[cfg(unix)]
fn exec(argv: &[String], force_fallback: bool) -> std::io::Error {
    use std::ffi::CString;
    let Ok(c_args) = argv.iter().map(|a| CString::new(a.as_bytes())).collect::<Result<Vec<_>, _>>() else {
        return std::io::Error::new(std::io::ErrorKind::InvalidInput, "argument holds a NUL");
    };
    let mut ptrs: Vec<*const libc::c_char> = c_args.iter().map(|a| a.as_ptr()).collect();
    ptrs.push(std::ptr::null());

    #[cfg(target_os = "macos")]
    {
        if !force_fallback {
            if let Some(err) = spawn_exec_disclaimed(&ptrs) {
                return err;
            }
        }
    }
    let _ = force_fallback;
    unsafe { libc::execvp(ptrs[0], ptrs.as_ptr()) };
    std::io::Error::last_os_error()
}

#[cfg(not(unix))]
fn exec(argv: &[String], _force_fallback: bool) -> std::io::Error {
    // No responsibility to disclaim: run it and pass its exit code on.
    match std::process::Command::new(&argv[0]).args(&argv[1..]).status() {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(e) => e,
    }
}

#[cfg(target_os = "macos")]
type SetDisclaim = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, libc::c_int) -> libc::c_int;

/// The symbol, when this macOS has it.
#[cfg(target_os = "macos")]
fn set_disclaim_fn() -> Option<SetDisclaim> {
    let name = c"responsibility_spawnattrs_setdisclaim";
    let sym = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    if sym.is_null() {
        None
    } else {
        Some(unsafe { std::mem::transmute::<*mut libc::c_void, SetDisclaim>(sym) })
    }
}

/// `posix_spawnp` with SETEXEC and disclaim. `None` means fall back to a
/// plain exec (no symbol, or a spawn attribute refused); `Some` is a failure
/// of the exec itself.
#[cfg(target_os = "macos")]
fn spawn_exec_disclaimed(argv: &[*const libc::c_char]) -> Option<std::io::Error> {
    // POSIX_SPAWN_SETEXEC, from <spawn.h>; libc does not export it.
    const POSIX_SPAWN_SETEXEC: libc::c_short = 0x0040;
    extern "C" {
        static environ: *const *const libc::c_char;
    }
    let set_disclaim = set_disclaim_fn()?;
    unsafe {
        let mut attr: libc::posix_spawnattr_t = std::mem::zeroed();
        if libc::posix_spawnattr_init(&mut attr) != 0 {
            return None;
        }
        let ok = libc::posix_spawnattr_setflags(&mut attr, POSIX_SPAWN_SETEXEC) == 0 && set_disclaim(&mut attr, 1) == 0;
        if !ok {
            libc::posix_spawnattr_destroy(&mut attr);
            return None;
        }
        let mut pid: libc::pid_t = 0;
        let rc = libc::posix_spawnp(
            &mut pid,
            argv[0],
            std::ptr::null(),
            &attr,
            argv.as_ptr() as *const *mut libc::c_char,
            environ as *const *mut libc::c_char,
        );
        libc::posix_spawnattr_destroy(&mut attr);
        Some(std::io::Error::from_raw_os_error(rc))
    }
}

/// Whether this Mac has the disclaim symbol. Reported by `serve` once.
pub fn supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        set_disclaim_fn().is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}
