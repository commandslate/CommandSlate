// `cs-engine disclaim-exec`: the command runs with its argv and environment
// as given and its exit code kept, with the disclaim symbol and without it.
#![cfg(unix)]

use std::process::Command;

const ENGINE: &str = env!("CARGO_BIN_EXE_cs-engine");

fn trampoline(force_fallback: bool) -> Command {
    let mut cmd = Command::new(ENGINE);
    cmd.args(["disclaim-exec", "--"]);
    if force_fallback {
        cmd.env(cs_engine::disclaim::FORCE_FALLBACK_ENV, "1");
    }
    cmd
}

fn passes_argv_env_and_exit_code(force_fallback: bool) {
    let out = trampoline(force_fallback)
        .args([
            "/bin/sh",
            "-c",
            r#"printf '%s|' "$0" "$@"; printf '%s|%s|%s' "$CS_T_VALUE" "$$" "${CS_DISCLAIM_FORCE_FALLBACK-unset}"; exit 7"#,
            "zero",
            "one two",
            "",
            "--",
        ])
        .env("CS_T_VALUE", "kept = yes")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(7), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let text = String::from_utf8(out.stdout).unwrap();
    let parts: Vec<&str> = text.split('|').collect();
    assert_eq!(&parts[..4], ["zero", "one two", "", "--"]);
    assert_eq!(parts[4], "kept = yes");
    // The seam is gone before the exec.
    assert_eq!(parts[6], "unset");
}

#[test]
fn disclaimed_exec_passes_argv_env_and_exit_code() {
    passes_argv_env_and_exit_code(false);
}

#[test]
fn fallback_exec_passes_argv_env_and_exit_code() {
    passes_argv_env_and_exit_code(true);
}

#[test]
fn exec_keeps_the_pid() {
    for fallback in [false, true] {
        let child = trampoline(fallback).args(["/bin/sh", "-c", "echo $$"]).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let pid = child.id();
        let out = child.wait_with_output().unwrap();
        assert_eq!(String::from_utf8(out.stdout).unwrap().trim(), pid.to_string());
    }
}

#[test]
fn exec_searches_path_and_reports_a_missing_program() {
    for fallback in [false, true] {
        let ok = trampoline(fallback).args(["true"]).status().unwrap();
        assert_eq!(ok.code(), Some(0));
        let missing = trampoline(fallback).args(["cs-no-such-program-here"]).output().unwrap();
        assert_eq!(missing.status.code(), Some(127));
        assert!(String::from_utf8_lossy(&missing.stderr).contains("cs-no-such-program-here"));
    }
}

#[test]
fn resolve_finds_programs_as_a_spawn_would() {
    use cs_engine::disclaim::resolve;
    assert!(resolve("sh", Some("/usr/bin:/bin"), "").is_some());
    assert!(resolve("cs-no-such-program-here", Some("/usr/bin:/bin"), "").is_none());
    assert_eq!(resolve("/bin/sh", None, "").unwrap().to_str(), Some("/bin/sh"));
    assert_eq!(resolve("./sh", None, "/bin").unwrap().to_str(), Some("/bin/./sh"));
    assert!(resolve("./missing", None, "/bin").is_none());
}
