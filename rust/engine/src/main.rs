// cs-engine - the process that holds CommandSlate's sessions while the app is
// closed, crashed or updating.
//
// Usage:
//   cs-engine serve  [--data-dir <path>] [--idle-minutes N] [--app-version X]
//   cs-engine status [--data-dir <path>]
//   cs-engine stop   [--data-dir <path>]
//   cs-engine drain  [--data-dir <path>]
//   cs-engine share [on|off|pair|revoke <device>|install|uninstall]
//                                       sharing this computer with no app
//                                       open; `slatectl share` is the same
//                                       (see src/lan_cli.rs)
//   cs-engine cli <command> [args]      `slatectl` (see src/slatectl.rs)
//   cs-engine --build-id                the id CI built this from (none
//                                       for a local build; src/build_id.rs)
//   cs-engine disclaim-exec -- <argv>   exec argv as its own responsible
//                                       process (see src/disclaim.rs)
//
// The CLI is the off switch on a desktop with no tray.

use std::time::Duration;

use cs_engine::client::Client;
use cs_engine::endpoint::{self, DATA_DIR_ENV};
use cs_engine::protocol::{iso8601_now, PROTOCOL_VERSION};
use cs_engine::server::{Config, Engine};
use serde_json::{json, Value};

/// Reported as `daemonVersion`; the app passes its own so a version check
/// sees the build that started it.
const APP_VERSION_ENV: &str = "COMMANDSLATE_APP_VERSION";

fn flag(args: &[String], name: &str) -> Option<String> {
    let at = args.iter().position(|a| a == name)?;
    args.get(at + 1).cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map_or("serve", String::as_str).to_string();
    // `slatectl`: it finds its workspace from the pane's environment or the
    // directory it runs in, so it takes no data root.
    if command == "cli" {
        std::process::exit(cs_engine::slatectl::run(&args[1..]));
    }
    // The agents' CommandSlate tools, their shared host and the Claude
    // hooks. Like `cli`, it reads its pane from the launch's environment.
    if command == "mcp" {
        std::process::exit(cs_engine::mcp_server::main(&args[1..]));
    }
    // Replaces itself with the command; returns only on failure.
    if command == cs_engine::disclaim::TRAMPOLINE {
        std::process::exit(cs_engine::disclaim::run_trampoline(&args[1..]));
    }
    // The id CI built this from (src/build_id.rs), which the app compares
    // with the running engine's before relabeling it; nothing for a local or
    // dirty build.
    if command == "--build-id" {
        if let Some(id) = cs_engine::build_id::build_id() {
            println!("{id}");
        }
        std::process::exit(0);
    }
    // The hand-over an upgrade (upg1) gives this build: asked before one.
    if command == "handoff-format" {
        println!("{}", cs_engine::server::handoff_format_line());
        std::process::exit(0);
    }
    // Every hand-over format this build reads, for an engine that knows to ask.
    if command == "handoff-formats" {
        println!("{}", cs_engine::server::handoff_formats_line());
        std::process::exit(0);
    }
    // Sharing a computer nobody sits at, from a shell on it (`slatectl share`
    // is the same): the app's own folder is the one meant unless another is named.
    if command == "share" {
        std::process::exit(cs_engine::lan_cli::main(&args[1..]));
    }
    let data_root = flag(&args, "--data-dir").or_else(|| flag(&args, "--data-root")).or_else(|| std::env::var(DATA_DIR_ENV).ok()).unwrap_or_default();
    if data_root.is_empty() {
        eprintln!(
            "No data root. Pass --data-dir <path> or set {DATA_DIR_ENV}.\n\
             The engine does not guess: it would publish its endpoint somewhere the app is not looking."
        );
        std::process::exit(2);
    }
    if let Err(e) = endpoint::ensure_dir(&data_root) {
        eprintln!("cannot create {data_root}: {e}");
        std::process::exit(2);
    }
    let code = match command.as_str() {
        "serve" => serve(&data_root, &args),
        "status" => status(&data_root),
        "stop" => simple(&data_root, "shutdown", "stopped"),
        "drain" => simple(&data_root, "drain", "draining - existing sessions kept until they exit"),
        other => {
            eprintln!("Unknown command \"{other}\". Use serve, status, stop, drain or share.");
            2
        }
    };
    std::process::exit(code);
}

fn serve(data_root: &str, args: &[String]) -> i32 {
    // Before any child is started, so none opens a console window of its own.
    cs_engine::quiet_console::take();
    let idle = flag(args, "--idle-minutes").and_then(|v| v.parse::<u64>().ok()).unwrap_or(5);
    let version =
        flag(args, "--app-version").or_else(|| std::env::var(APP_VERSION_ENV).ok()).unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());

    // Exec'd by an upgrade (upg1) in the place of the engine that wrote this
    // hand-over: its endpoint is this process's own.
    let resume = flag(args, "--resume").filter(|_| cfg!(unix));
    // Otherwise ask before binding: two ephemeral binds both succeed, so a
    // live engine answering is the whole check.
    if resume.is_none() {
        // A port that takes the connection but does not answer at once may
        // be an engine part way through an upgrade's exec: given longer.
        let listening = || {
            endpoint::read_endpoint(data_root).is_some_and(|e| {
                let at = std::net::SocketAddr::from(([127, 0, 0, 1], e.port));
                std::net::TcpStream::connect_timeout(&at, Duration::from_millis(300)).is_ok()
            })
        };
        let existing = Client::connect_at(data_root, Duration::from_millis(800))
            .or_else(|| listening().then(|| Client::connect_at(data_root, Duration::from_secs(10))).flatten());
        if let Some(existing) = existing {
            println!(
                "[engine] already running (pid {}, {}) - nothing to do",
                existing.welcome.get("pid").unwrap_or(&Value::Null),
                existing.welcome.get("daemonVersion").and_then(Value::as_str).unwrap_or("")
            );
            return 0;
        }
        endpoint::remove_endpoint(data_root);
    }
    cs_engine::setup_queue::set_data_root(data_root);
    cs_engine::plugin_hooks::set_data_root(data_root);
    cs_engine::providers::added::set_data_root(std::path::Path::new(data_root));
    if cfg!(target_os = "macos") && !cs_engine::disclaim::supported() {
        println!("[engine] no responsibility disclaim on this macOS - children bill to CommandSlate");
    }
    // An engine started from the Dock has a bare PATH, which finds neither
    // the agents' CLIs nor what their shell commands run (node, cargo...).
    // Every child gets the operator's shell's, as a terminal shows it. Set
    // before the runtime starts, while this is the only thread.
    std::env::set_var("PATH", cs_engine::worktree_setup::shell_path());
    // Every child inherits it, so a worktree delete can tell the processes
    // CommandSlate started from the operator's own (worktree_procs).
    std::env::set_var(cs_engine::worktree_procs::MARKER, "1");
    // Shell integration from the retired Development tools, taken back out.
    cs_engine::devtools_retired::sweep(std::path::Path::new(data_root));
    // The store's schema, checked before anything reads a thread. The engine
    // serves without it: terminals still work, and each thread request answers
    // with this same error.
    if let Err(e) = cs_engine::db::open(std::path::Path::new(data_root)) {
        println!("[engine] the store could not be opened: {e}");
    }
    // A Mod Space made when the engine wrote its icon shows the app's own now.
    if cs_engine::mod_space::drop_old_mark(std::path::Path::new(data_root)) {
        println!("[engine] took the Mod Space's old icon off; the app draws it now");
    }

    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("[engine] no runtime: {e}");
            return 1;
        }
    };
    runtime.block_on(async {
        let engine =
            Engine::new(Config { data_root: data_root.to_string(), version: version.clone(), idle_shutdown: Duration::from_secs(idle * 60) });
        let resumed = match &resume {
            #[cfg(unix)]
            Some(path) => match engine.resume(std::path::Path::new(path)).await {
                Ok(()) => true,
                Err(e) => {
                    // Its sessions are lost with it; the app is served all the same.
                    println!("[engine] could not take the upgrade's hand-over over: {e} - starting afresh");
                    false
                }
            },
            _ => false,
        };
        if !resumed {
            if let Err(e) = engine.start().await {
                eprintln!("[engine] could not bind a loopback port: {e}");
                return 1;
            }
        }
        // Read our own record back: of two engines that both got past the
        // probe, the one overwritten stands down while it holds nothing.
        let ours = engine.endpoint();
        if endpoint::read_endpoint(data_root).map(|e| e.port) != ours.as_ref().map(|e| e.port) {
            println!("[engine] another engine published first - standing down");
            engine.shutdown(false);
            return 0;
        }
        write_info(data_root, &version, ours.map(|e| e.port));

        // A signal takes the sessions down with the engine; a client
        // disconnecting never does.
        let on_signal = engine.clone();
        tokio::spawn(async move {
            wait_for_signal().await;
            println!("[engine] signal received - shutting down");
            on_signal.shutdown(true);
        });

        engine.wait_done().await;
        let _ = std::fs::remove_file(endpoint::info_path(data_root));
        println!("[engine] stopped");
        0
    })
}

#[cfg(unix)]
async fn wait_for_signal() {
    use tokio::signal::unix::{signal, SignalKind};
    let Ok(mut term) = signal(SignalKind::terminate()) else {
        let _ = tokio::signal::ctrl_c().await;
        return;
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}

#[cfg(not(unix))]
async fn wait_for_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

/// The port but never the token: this file is for reading and pasting into
/// a bug report.
fn write_info(data_root: &str, version: &str, port: Option<u16>) {
    let info = json!({
        "pid": std::process::id(),
        "version": version,
        "protocolVersion": PROTOCOL_VERSION,
        "port": port,
        "startedAt": iso8601_now(),
    });
    let _ = std::fs::write(endpoint::info_path(data_root), info.to_string());
}

fn status(data_root: &str) -> i32 {
    let Some(mut client) = Client::connect_at(data_root, Duration::from_secs(3)) else {
        println!("not running");
        return 1;
    };
    let sessions = client.request("list", json!({})).ok().and_then(|r| r.get("sessions").and_then(Value::as_array).cloned()).unwrap_or_default();
    println!(
        "running: {} (pid {}), {} session(s)",
        client.welcome.get("daemonVersion").and_then(Value::as_str).unwrap_or(""),
        client.welcome.get("pid").unwrap_or(&Value::Null),
        sessions.len()
    );
    for s in sessions {
        let state = if s["running"] == Value::Bool(true) { "running".to_string() } else { format!("exited {}", s["exitCode"]) };
        println!(
            "  {}  {}  {}#{}  {}  {}B buffered  {}",
            s["sessionId"].as_str().unwrap_or(""),
            s["kind"].as_str().unwrap_or(""),
            s["key"]["boardDir"].as_str().unwrap_or(""),
            s["key"]["paneId"].as_str().unwrap_or(""),
            state,
            s["bufferedBytes"],
            if s["attached"] == Value::Bool(true) { "attached" } else { "headless" },
        );
    }
    0
}

fn simple(data_root: &str, request: &str, done: &str) -> i32 {
    let Some(mut client) = Client::connect_at(data_root, Duration::from_secs(3)) else {
        println!("not running");
        return 0;
    };
    match client.request(request, json!({})) {
        Ok(_) => {
            println!("{done}");
            0
        }
        Err(e) => {
            eprintln!("{request} failed: {e}");
            1
        }
    }
}
