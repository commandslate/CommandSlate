// `slatectl share ...` (the same as `cs-engine share ...`): sharing a
// computer nobody sits at (env1). Everything the app's Settings >
// Environments does on the host, from a shell on it (an SSH session is one),
// and the engine kept running without the app ever being opened. The app
// does all of it too: this is only for a computer with no screen to open it on.
//
//   slatectl share                  what is shared, and with whom
//   slatectl share on [--repos <folder>]
//   slatectl share off
//   slatectl share pair             opens pairing and waits for a computer to ask
//   slatectl share revoke <device>
//   slatectl share install          the engine starts with this computer
//   slatectl share uninstall
//
// The requests are the loopback-only ones the app sends, so this is no new
// way in: it needs the same account's `daemon.endpoint`. A pairing is
// approved only by a yes typed at a terminal, so nothing that pipes its
// input in (a script, an agent's shell) can let a computer in.

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::client::Client;

/// How long `lan pair` waits between looks at the engine for a computer asking.
const PAIR_POLL: Duration = Duration::from_millis(700);

/// Where the app keeps its data on this computer when nothing says otherwise:
/// the folder a shell on a computer the app was never opened on has no other
/// way to name. The app's own rule (`defaultDataDir` in the client).
pub fn default_data_root() -> Option<String> {
    let home = PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?);
    let dir = if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map_or_else(|| home.join("AppData").join("Roaming"), PathBuf::from).join("commandslate")
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("commandslate")
    } else {
        std::env::var_os("XDG_DATA_HOME").map_or_else(|| home.join(".local").join("share"), PathBuf::from).join("commandslate")
    };
    Some(dir.to_string_lossy().into_owned())
}

/// Six digits as two groups of three, as the app shows them.
fn spaced(code: &str) -> String {
    if code.len() == 6 && code.is_ascii() {
        format!("{} {}", &code[..3], &code[3..])
    } else {
        code.to_string()
    }
}

fn text<'a>(m: &'a Map<String, Value>, key: &str) -> &'a str {
    m.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A request's reply, or the engine's own words for why not.
fn ask(engine: &mut Client, kind: &str, fields: Value) -> Result<Map<String, Value>, String> {
    let reply = engine.request(kind, fields).map_err(|e| format!("the engine did not answer: {e}"))?;
    if text(&reply, "type") == "error" {
        return Err(text(&reply, "message").to_string());
    }
    Ok(reply)
}

fn print_status(out: &mut dyn Write, status: &Map<String, Value>) {
    let on = status.get("enabled") == Some(&Value::Bool(true));
    let port = status.get("port").and_then(Value::as_u64);
    let addresses: Vec<&str> =
        status.get("addresses").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let _ = match (on, port) {
        (true, Some(port)) => writeln!(out, "sharing: on, as \"{}\" at {} port {port}", text(status, "hostName"), addresses.join(", ")),
        (true, None) => writeln!(out, "sharing: on, but not listening"),
        _ => writeln!(out, "sharing: off"),
    };
    let _ = writeln!(out, "repos folder: {}", text(status, "reposRoot"));
    let _ = writeln!(out, "certificate: {}", text(status, "fingerprint"));
    let devices = status.get("devices").and_then(Value::as_array).cloned().unwrap_or_default();
    if devices.is_empty() {
        let _ = writeln!(out, "paired computers: none");
    } else {
        let _ = writeln!(out, "paired computers:");
        for d in devices {
            let seen = d.get("lastSeenAt").and_then(Value::as_str).map_or_else(|| "never connected".to_string(), |at| format!("last seen {at}"));
            let _ = writeln!(out, "  {}  {}  {seen}", d["id"].as_str().unwrap_or(""), d["name"].as_str().unwrap_or(""));
        }
    }
}

/// Opens pairing and answers the computer that asks. The answer is typed
/// here, by someone who can see both numbers: there is no flag that says yes.
fn pair(engine: &mut Client, input: &mut dyn BufRead, out: &mut dyn Write) -> Result<i32, String> {
    let status = ask(engine, "lanStatus", json!({}))?;
    if status.get("listening") != Some(&Value::Bool(true)) {
        return Err("This computer is not shared. Run `slatectl share on` first.".into());
    }
    let before = status.get("devices").and_then(Value::as_array).map_or(0, Vec::len);
    let opened = ask(engine, "lanCreatePairingCode", json!({}))?;
    let _ = writeln!(out, "Pairing is open for 5 minutes.");
    let _ = writeln!(
        out,
        "On the computer that will delegate here, open Settings > Environments and choose \"{}\" under Pair a target.",
        text(&status, "hostName")
    );
    let _ = writeln!(out, "Or open this link there (it works once):\n  commandslate://pair?code={}", text(&opened, "code"));
    let _ = writeln!(out, "Waiting for a computer to ask...");
    let _ = out.flush();
    // A request refused here is not asked about twice.
    let mut asked = std::collections::HashSet::new();
    loop {
        std::thread::sleep(PAIR_POLL);
        let now = ask(engine, "lanStatus", json!({}))?;
        let devices = now.get("devices").and_then(Value::as_array).cloned().unwrap_or_default();
        if devices.len() > before {
            // The link or code was used: that pairing needs no answer here.
            let _ = writeln!(out, "Paired with \"{}\".", devices.last().and_then(|d| d["name"].as_str()).unwrap_or(""));
            return Ok(0);
        }
        if now.get("pairingOpenUntil").is_none() {
            let _ = writeln!(out, "Pairing closed with nothing paired.");
            return Ok(1);
        }
        let Some(request) = now.get("pairingRequest").and_then(Value::as_object) else { continue };
        let request_id = text(request, "requestId").to_string();
        if !asked.insert(request_id.clone()) {
            continue;
        }
        let device = text(request, "deviceName");
        let _ = writeln!(out, "\n\"{device}\" wants to pair. Its screen should show:\n\n    {}\n", spaced(text(request, "code")));
        let _ = write!(out, "Is that the number on \"{device}\"? It will be able to run threads here as you. [y/N] ");
        let _ = out.flush();
        let mut line = String::new();
        // Nothing to read (not a terminal) is a no.
        let _ = input.read_line(&mut line);
        let yes = matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes");
        match ask(engine, "lanAnswerPairing", json!({"requestId": request_id, "approve": yes})) {
            Ok(_) if yes => {
                let _ = writeln!(out, "Paired with \"{device}\".");
                return Ok(0);
            }
            Ok(_) => {
                let _ = writeln!(out, "Refused. Still waiting for a computer to ask (Ctrl-C to stop)...");
                let _ = out.flush();
            }
            // It left while the question was up.
            Err(why) => {
                let _ = writeln!(out, "{why}");
            }
        }
    }
}

/// `slatectl share ...` as a shell runs it, [args] being what follows
/// `share`: the exit code. The data folder is the one named (`--data-dir`,
/// else the environment's), else the app's own. The question `pair` asks is
/// answered from a terminal only; input piped in reads as nothing, which is
/// a no.
pub fn main(args: &[String]) -> i32 {
    use std::io::IsTerminal;
    let mut named = None;
    let mut rest: Vec<String> = Vec::new();
    let mut words = args.iter();
    while let Some(word) = words.next() {
        if word == "--data-dir" || word == "--data-root" {
            named = words.next().cloned();
        } else {
            rest.push(word.clone());
        }
    }
    let Some(data_root) =
        named.or_else(|| std::env::var(crate::endpoint::DATA_DIR_ENV).ok()).filter(|root| !root.is_empty()).or_else(default_data_root)
    else {
        eprintln!("Could not tell where CommandSlate keeps its data. Pass --data-dir <path>.");
        return 2;
    };
    let mut out = std::io::stdout();
    if matches!(rest.first().map(String::as_str), Some("install" | "uninstall")) {
        if let Err(e) = crate::endpoint::ensure_dir(&data_root) {
            eprintln!("cannot create {data_root}: {e}");
            return 2;
        }
        return run_service(&data_root, &rest, &mut out);
    }
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        run_lan(&data_root, &rest, &mut stdin.lock(), &mut out)
    } else {
        run_lan(&data_root, &rest, &mut std::io::empty(), &mut out)
    }
}

/// `slatectl share <command>` against the engine on [data_root]; the exit code.
pub fn run_lan(data_root: &str, args: &[String], input: &mut dyn BufRead, out: &mut dyn Write) -> i32 {
    let command = args.first().map_or("status", String::as_str);
    if !matches!(command, "status" | "on" | "off" | "pair" | "revoke") {
        let _ = writeln!(out, "Unknown command \"share {command}\". Use on, off, pair, status, revoke <device>, install or uninstall.");
        return 2;
    }
    let Some(mut engine) = Client::connect_at(data_root, Duration::from_secs(3)) else {
        let _ = writeln!(
            out,
            "CommandSlate is not running here ({data_root}).\nOpen the app, or run `slatectl share install` to keep its engine running without it."
        );
        return 1;
    };
    let done = match command {
        "status" => ask(&mut engine, "lanStatus", json!({})).map(|s| {
            print_status(out, &s);
            0
        }),
        "on" | "off" => {
            let mut fields = json!({"enabled": command == "on"});
            if let Some(at) = args.iter().position(|a| a == "--repos") {
                match args.get(at + 1) {
                    Some(folder) => fields["reposRoot"] = json!(folder),
                    None => {
                        let _ = writeln!(out, "--repos needs a folder.");
                        return 2;
                    }
                }
            }
            ask(&mut engine, "lanConfigure", fields).map(|s| {
                print_status(out, &s);
                if command == "on" {
                    let _ = writeln!(out, "Next: `slatectl share pair` to let a computer in.");
                }
                0
            })
        }
        "pair" => pair(&mut engine, input, out),
        _ => match args.get(1) {
            None => Err("Which one? `slatectl share` lists them: `slatectl share revoke <device>`.".into()),
            Some(device) => ask(&mut engine, "lanRevokeDevice", json!({"deviceId": device})).map(|s| {
                print_status(out, &s);
                0
            }),
        },
    };
    done.unwrap_or_else(|why| {
        let _ = writeln!(out, "{why}");
        1
    })
}

/// The service's name, as systemd and launchd know it.
const SYSTEMD_UNIT: &str = "commandslate-engine.service";
const LAUNCHD_LABEL: &str = "ai.commandslate.engine";

/// A path as one word of a systemd command line.
fn systemd_word(path: &str) -> String {
    format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%").replace('$', "$$"))
}

/// The user unit that keeps the engine running. A clean exit (the engine
/// idling out with sharing off) is left alone; anything else is restarted.
pub fn systemd_unit(exe: &str, data_root: &str) -> String {
    format!(
        "[Unit]\nDescription=CommandSlate engine\nAfter=network-online.target\nWants=network-online.target\n\n\
         [Service]\nExecStart={} serve --data-dir {}\nRestart=on-failure\nRestartSec=5\n\n\
         [Install]\nWantedBy=default.target\n",
        systemd_word(exe),
        systemd_word(data_root)
    )
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// The launch agent that starts the engine when its account signs in.
pub fn launchd_plist(exe: &str, data_root: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n<dict>\n\
         \t<key>Label</key>\n\t<string>{LAUNCHD_LABEL}</string>\n\
         \t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>{}</string>\n\t\t<string>serve</string>\n\t\t<string>--data-dir</string>\n\t\t<string>{}</string>\n\t</array>\n\
         \t<key>RunAtLoad</key>\n\t<true/>\n\
         \t<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>\n\
         </dict>\n</plist>\n",
        xml(exe),
        xml(data_root)
    )
}

fn ran(program: &str, args: &[&str]) -> bool {
    std::process::Command::new(program)
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn service_file() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    if cfg!(target_os = "macos") {
        Some(home.join("Library").join("LaunchAgents").join(format!("{LAUNCHD_LABEL}.plist")))
    } else if cfg!(target_os = "linux") {
        let config = std::env::var_os("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from);
        Some(config.join("systemd").join("user").join(SYSTEMD_UNIT))
    } else {
        None
    }
}

fn launchd_domain() -> String {
    let uid =
        std::process::Command::new("id").arg("-u").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    format!("gui/{uid}")
}

/// `slatectl share install|uninstall`: the engine kept running by the
/// OS, for a computer the app is never opened on.
pub fn run_service(data_root: &str, args: &[String], out: &mut dyn Write) -> i32 {
    let command = args.first().map_or("", String::as_str);
    let Some(file) = service_file() else {
        let _ = writeln!(out, "Starting the engine with the computer is set up on Linux and macOS only.");
        return 1;
    };
    match command {
        "install" => {
            let Ok(exe) = std::env::current_exe() else {
                let _ = writeln!(out, "Could not tell where cs-engine is.");
                return 1;
            };
            let exe = exe.to_string_lossy();
            let body = if cfg!(target_os = "macos") { launchd_plist(&exe, data_root) } else { systemd_unit(&exe, data_root) };
            if let Err(e) = file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&file, body)) {
                let _ = writeln!(out, "Could not write {}: {e}", file.display());
                return 1;
            }
            let _ = writeln!(out, "Wrote {}", file.display());
            let path = file.to_string_lossy();
            let started = if cfg!(target_os = "macos") {
                let domain = launchd_domain();
                let _ = ran("launchctl", &["bootout", &domain, &path]);
                ran("launchctl", &["bootstrap", &domain, &path])
            } else {
                ran("systemctl", &["--user", "daemon-reload"]) && ran("systemctl", &["--user", "enable", "--now", SYSTEMD_UNIT])
            };
            if !started {
                let _ = writeln!(out, "It is written but could not be started from here. Start it once by hand, or sign out and in.");
                return 1;
            }
            let _ = writeln!(out, "The engine is running and starts when you sign in.");
            if cfg!(target_os = "linux") {
                // Without lingering, a user's services start at sign-in, not at boot.
                if ran("loginctl", &["enable-linger"]) {
                    let _ = writeln!(out, "It also starts when this computer boots, with nobody signed in.");
                } else {
                    let _ = writeln!(out, "To start it at boot with nobody signed in, run: sudo loginctl enable-linger \"$USER\"");
                }
            } else {
                let _ = writeln!(out, "A Mac starts it at sign-in only: turn on automatic login in System Settings for a Mac left alone.");
            }
            let _ = writeln!(out, "Next: `slatectl share on`, then `slatectl share pair`.");
            0
        }
        "uninstall" => {
            let path = file.to_string_lossy();
            if cfg!(target_os = "macos") {
                let _ = ran("launchctl", &["bootout", &launchd_domain(), &path]);
            } else {
                let _ = ran("systemctl", &["--user", "disable", "--now", SYSTEMD_UNIT]);
            }
            match std::fs::remove_file(&file) {
                Ok(()) => {
                    let _ = writeln!(out, "Removed {}. The engine no longer starts with this computer.", file.display());
                    0
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    let _ = writeln!(out, "It was not installed.");
                    0
                }
                Err(e) => {
                    let _ = writeln!(out, "Could not remove {}: {e}", file.display());
                    1
                }
            }
        }
        other => {
            let _ = writeln!(out, "Unknown command \"share {other}\". Use install or uninstall.");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_digits_read_as_two_groups() {
        assert_eq!(spaced("867816"), "867 816");
        assert_eq!(spaced("12"), "12");
    }

    #[test]
    fn the_unit_runs_this_engine_on_this_data_and_survives_awkward_paths() {
        let unit = systemd_unit("/opt/Command Slate/cs-engine", "/home/k/.local/share/100%\"mine\"");
        assert!(unit.contains("ExecStart=\"/opt/Command Slate/cs-engine\" serve --data-dir \"/home/k/.local/share/100%%\\\"mine\\\"\"\n"));
        assert!(unit.contains("Restart=on-failure"));
        assert!(unit.contains("WantedBy=default.target"));
    }

    #[test]
    fn the_launch_agent_runs_this_engine_and_is_not_restarted_after_a_clean_exit() {
        let plist = launchd_plist("/Applications/A&B.app/cs-engine", "/Users/k/Library/Application Support/commandslate");
        assert!(plist.contains("<string>/Applications/A&amp;B.app/cs-engine</string>"));
        assert!(plist.contains("<string>--data-dir</string>\n\t\t<string>/Users/k/Library/Application Support/commandslate</string>"));
        assert!(plist.contains("<key>SuccessfulExit</key>\n\t\t<false/>"));
    }
}
