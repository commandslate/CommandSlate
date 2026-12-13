// A harness CLI's own sign-in, run in the background
// runs it: its output is watched for
// the browser page or a device code, a pasted code is written to its stdin,
// and a run that goes quiet before handing the operator anything is stopped.
// The states are structured; the client words them. A pasted code is never
// kept, logged or echoed.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::sync::Locked;

/// How long a sign-in may print nothing before it is stopped, until the
/// operator has been handed a page or a code.
pub const NO_PROGRESS: Duration = Duration::from_secs(45);

const TAIL_LINES: usize = 5;

fn marker(cell: &'static std::sync::OnceLock<regex::Regex>, pattern: &str) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).expect("login marker"))
}

fn url_in(line: &str) -> Option<String> {
    static URL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    marker(&URL, r#"https?://[^\s<>"]+"#).find(line).map(|m| m.as_str().to_string())
}

fn names_device_code(line: &str) -> bool {
    static DEVICE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    marker(&DEVICE, r"(?i)(device code|user code|enter the code)").is_match(line)
}

fn rejects_code(line: &str) -> bool {
    static INVALID: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    marker(&INVALID, r"(?i)invalid (auth(orization)? )?code").is_match(line)
}

/// A `code#state` value or a callback URL carrying both.
pub fn parse_manual_code(raw: &str) -> Option<(String, String)> {
    let value = raw.trim();
    if value.is_empty() {
        return None;
    }
    if value.starts_with("http://") || value.starts_with("https://") {
        let query = value.split_once('?')?.1.split('#').next()?;
        let mut code = None;
        let mut state = None;
        for pair in query.split('&') {
            let (key, v) = pair.split_once('=').unwrap_or((pair, ""));
            let v = percent_decode(v);
            match key {
                "code" if code.is_none() => code = Some(v.trim().to_string()),
                "state" if state.is_none() => state = Some(v.trim().to_string()),
                _ => {}
            }
        }
        return match (code, state) {
            (Some(c), Some(s)) if !c.is_empty() && !s.is_empty() => Some((c, s)),
            _ => None,
        };
    }
    // The CLI's own rule: split on `#`, the first two parts both needed.
    let mut parts = value.split('#');
    let (code, state) = (parts.next()?.trim(), parts.next()?.trim());
    (!code.is_empty() && !state.is_empty()).then(|| (code.to_string(), state.to_string()))
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => match std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                Some(b) => {
                    out.push(b);
                    i += 2;
                }
                None => out.push(b'%'),
            },
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Why a sign-in did not finish, for the client to word.
#[derive(Clone, Debug, PartialEq)]
pub enum Failure {
    NoCommand,
    Launch {
        executable: String,
        error: String,
    },
    /// The CLI exited non-zero: its last lines, else nothing heard.
    Exited {
        executable: String,
        code: i32,
        tail: Option<String>,
    },
    /// Stopped after going quiet; [heard] is whether it printed anything.
    Quiet {
        heard: bool,
        seconds: u64,
    },
    Cancelled,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    Waiting,
    AwaitingBrowser,
    DeviceCode,
    Succeeded,
    Failed(Failure),
}

#[derive(Clone, Debug)]
struct State {
    phase: Phase,
    /// The line that named the page or the device code.
    text: Option<String>,
    url: Option<String>,
    /// The CLI's own line refusing a code, or None.
    code_error: Option<String>,
    /// A paste that is not a whole code.
    bad_paste: bool,
    code_submitted: bool,
    heard: bool,
    operator_has_ball: bool,
    last_line: Instant,
    tail: Vec<String>,
    cancelled: bool,
    timed_out: bool,
}

/// One running sign-in. Dropping it leaves the process alone; [Login::cancel] ends it.
pub struct Login {
    state: Arc<Mutex<State>>,
    child: Arc<Mutex<Option<Child>>>,
    stdin: Mutex<Option<ChildStdin>>,
}

impl Login {
    /// Starts [executable] with [args] under [env] (PATH and the account home).
    pub fn start(executable: &Path, args: &[&str], env: &[(String, String)], quiet_after: Duration) -> Arc<Login> {
        let state = State {
            phase: Phase::Waiting,
            text: None,
            url: None,
            code_error: None,
            bad_paste: false,
            code_submitted: false,
            heard: false,
            operator_has_ball: false,
            last_line: Instant::now(),
            tail: Vec::new(),
            cancelled: false,
            timed_out: false,
        };
        let login = Arc::new(Login { state: Arc::new(Mutex::new(state)), child: Arc::new(Mutex::new(None)), stdin: Mutex::new(None) });
        let shown = executable.to_string_lossy().into_owned();
        if args.is_empty() {
            login.state.locked().phase = Phase::Failed(Failure::NoCommand);
            return login;
        }
        let mut command = Command::new(executable);
        command.args(args).envs(env.iter().map(|(k, v)| (k, v))).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW: a hidden background process.
            command.creation_flags(0x0800_0000);
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(e) => {
                login.state.locked().phase = Phase::Failed(Failure::Launch { executable: shown, error: e.to_string() });
                return login;
            }
        };
        *login.stdin.locked() = child.stdin.take();
        let readers: Vec<_> = [
            child.stdout.take().map(|o| Box::new(o) as Box<dyn std::io::Read + Send>),
            child.stderr.take().map(|e| Box::new(e) as Box<dyn std::io::Read + Send>),
        ]
        .into_iter()
        .flatten()
        .map(|stream| {
            let state = login.state.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    watch_line(&state, &line);
                }
            })
        })
        .collect();
        *login.child.locked() = Some(child);
        let (state, child) = (login.state.clone(), login.child.clone());
        std::thread::spawn(move || supervise(&state, &child, readers, shown, quiet_after));
        login
    }

    pub fn phase(&self) -> Phase {
        self.state.locked().phase.clone()
    }

    pub fn is_finished(&self) -> bool {
        matches!(self.phase(), Phase::Succeeded | Phase::Failed(_))
    }

    /// The tail a failure carries, for the hub's summary.
    pub fn failure(&self) -> Option<Failure> {
        match self.phase() {
            Phase::Failed(f) => Some(f),
            _ => None,
        }
    }

    fn awaiting_code(&self) -> bool {
        let s = self.state.locked();
        s.phase == Phase::AwaitingBrowser && !s.cancelled && !s.timed_out && self.child.locked().is_some()
    }

    /// Writes a pasted code to the CLI. False when it was refused or there was nothing to give it to.
    pub fn submit_code(&self, raw: &str) -> bool {
        if !self.awaiting_code() {
            return false;
        }
        let Some((code, state)) = parse_manual_code(raw) else {
            let mut s = self.state.locked();
            s.bad_paste = true;
            s.code_error = None;
            s.code_submitted = false;
            return false;
        };
        let written = self.stdin.locked().as_mut().is_some_and(|stdin| {
            // Flushed now: the child is blocked on this line.
            writeln!(stdin, "{code}#{state}").and_then(|()| stdin.flush()).is_ok()
        });
        if written {
            let mut s = self.state.locked();
            s.bad_paste = false;
            s.code_error = None;
            s.code_submitted = true;
        }
        written
    }

    pub fn cancel(&self) {
        {
            let mut s = self.state.locked();
            if s.cancelled || matches!(s.phase, Phase::Succeeded | Phase::Failed(_)) {
                return;
            }
            s.cancelled = true;
            s.phase = Phase::Failed(Failure::Cancelled);
        }
        kill(&self.child);
    }

    /// The `loginStatus` of the wire. Never the code itself.
    pub fn to_json(&self) -> Value {
        let s = self.state.locked();
        let mut out = Map::new();
        let phase = match &s.phase {
            Phase::Waiting => "waiting",
            Phase::AwaitingBrowser => "awaitingBrowser",
            Phase::DeviceCode => "deviceCode",
            Phase::Succeeded => "succeeded",
            Phase::Failed(_) => "failed",
        };
        out.insert("phase".into(), phase.into());
        if let Some(text) = &s.text {
            out.insert("text".into(), text.clone().into());
        }
        if let Some(url) = &s.url {
            out.insert("url".into(), url.clone().into());
        }
        if s.phase == Phase::AwaitingBrowser {
            if s.bad_paste {
                out.insert("codeError".into(), json!({"kind": "badPaste"}));
            } else if let Some(line) = &s.code_error {
                out.insert("codeError".into(), json!({"kind": "cli", "text": line}));
            }
            out.insert("codeSubmitted".into(), s.code_submitted.into());
        }
        if let Phase::Failed(failure) = &s.phase {
            out.insert("failure".into(), failure_json(failure));
        }
        Value::Object(out)
    }
}

pub fn failure_json(failure: &Failure) -> Value {
    match failure {
        Failure::NoCommand => json!({"kind": "noCommand"}),
        Failure::Launch { executable, error } => json!({"kind": "launch", "executable": executable, "error": error}),
        Failure::Exited { executable, code, tail } => {
            json!({"kind": "exited", "executable": executable, "exitCode": code, "tail": tail})
        }
        Failure::Quiet { heard, seconds } => json!({"kind": "quiet", "heard": heard, "seconds": seconds}),
        Failure::Cancelled => json!({"kind": "cancelled"}),
    }
}

fn watch_line(state: &Mutex<State>, line: &str) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let mut s = state.locked();
    // Given up on; never re-opened.
    if s.timed_out || s.cancelled {
        return;
    }
    s.last_line = Instant::now();
    s.heard = true;
    s.tail.push(trimmed.to_string());
    if s.tail.len() > TAIL_LINES {
        s.tail.remove(0);
    }
    if let Some(url) = url_in(trimmed).filter(|_| s.url.is_none()) {
        s.url = Some(url);
        s.operator_has_ball = true;
        s.phase = Phase::AwaitingBrowser;
        s.text = Some(trimmed.to_string());
        s.code_error = None;
        s.bad_paste = false;
        s.code_submitted = false;
    }
    if names_device_code(trimmed) {
        s.operator_has_ball = true;
        s.phase = Phase::DeviceCode;
        s.text = Some(trimmed.to_string());
    }
    // A rejected paste does not end the sign-in.
    if s.phase == Phase::AwaitingBrowser && rejects_code(trimmed) {
        s.code_error = Some(trimmed.to_string());
        s.bad_paste = false;
        s.code_submitted = false;
    }
}

fn kill(child: &Mutex<Option<Child>>) {
    if let Some(child) = child.locked().as_mut() {
        // Already dead, or refused: a terminal status follows either way.
        let _ = child.kill();
    }
}

/// Waits for the exit, stopping a run that goes quiet first.
fn supervise(
    state: &Mutex<State>,
    child: &Mutex<Option<Child>>,
    readers: Vec<std::thread::JoinHandle<()>>,
    executable: String,
    quiet_after: Duration,
) {
    let code = loop {
        let exited = child.locked().as_mut().map(|c| c.try_wait());
        match exited {
            Some(Ok(Some(status))) => break status.code().unwrap_or(-1),
            Some(Err(_)) | None => break -1,
            Some(Ok(None)) => {}
        }
        let quiet = {
            let mut s = state.locked();
            let due = !s.cancelled && !s.timed_out && !s.operator_has_ball && s.last_line.elapsed() >= quiet_after;
            if due {
                s.timed_out = true;
                s.phase = Phase::Failed(Failure::Quiet { heard: s.heard, seconds: quiet_after.as_secs() });
            }
            due
        };
        if quiet {
            kill(child);
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    for reader in readers {
        let _ = reader.join();
    }
    child.locked().take();
    let mut s = state.locked();
    // cancel() and the quiet stop already set their own terminal status.
    if s.cancelled || s.timed_out {
        return;
    }
    s.phase = if code == 0 {
        Phase::Succeeded
    } else {
        Phase::Failed(Failure::Exited { executable, code, tail: (!s.tail.is_empty()).then(|| s.tail.join("\n")) })
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pasted_code_reads_as_the_cli_reads_it() {
        assert_eq!(parse_manual_code(" abc#xyz "), Some(("abc".into(), "xyz".into())));
        assert_eq!(parse_manual_code("abc"), None);
        assert_eq!(parse_manual_code("#xyz"), None);
        assert_eq!(parse_manual_code("https://x.test/cb?code=a%2Bb&state=s"), Some(("a+b".into(), "s".into())));
        assert_eq!(parse_manual_code("https://x.test/cb?code=a"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_sign_in_reaches_the_browser_then_takes_a_code() {
        let script = "echo 'Open https://login.test/oauth?x=1 to sign in'; read line; [ \"$line\" = 'c1#s1' ] && exit 0; exit 3";
        let login = Login::start(Path::new("/bin/sh"), &["-c", script], &[], Duration::from_secs(10));
        let start = Instant::now();
        while login.phase() != Phase::AwaitingBrowser && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(login.to_json()["url"], "https://login.test/oauth?x=1");
        assert!(!login.submit_code("nohash"));
        assert_eq!(login.to_json()["codeError"]["kind"], "badPaste");
        assert!(login.submit_code("c1#s1"));
        while !login.is_finished() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(login.phase(), Phase::Succeeded);
    }

    #[cfg(unix)]
    #[test]
    fn a_quiet_sign_in_is_stopped_and_a_failed_one_keeps_its_tail() {
        let quiet = Login::start(Path::new("/bin/sh"), &["-c", "sleep 30"], &[], Duration::from_millis(300));
        let start = Instant::now();
        while !quiet.is_finished() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(quiet.failure(), Some(Failure::Quiet { heard: false, seconds: 0 }));
        let failed = Login::start(Path::new("/bin/sh"), &["-c", "echo one; echo two >&2; exit 4"], &[], Duration::from_secs(10));
        while !failed.is_finished() && start.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let Some(Failure::Exited { code, tail, .. }) = failed.failure() else { panic!("not exited") };
        assert_eq!(code, 4);
        assert!(tail.unwrap().contains("two"));
    }
}
