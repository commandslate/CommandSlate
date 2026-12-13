// An upgrade (upg1) on a real engine: it execs the build it is given in its
// own place, and a terminal and a pipe session it held keep running under
// the new one, with their ids, their output so far and their input.

#![cfg(unix)]

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use cs_engine::endpoint::read_endpoint;
use cs_engine::protocol::{control_frame, session_frame, Frame, FrameReader, FRAME_INPUT, FRAME_LINES, FRAME_OUTPUT, PROTOCOL_VERSION};
use serde_json::{json, Map, Value};

struct Engine {
    child: Child,
    root: PathBuf,
}

impl Drop for Engine {
    fn drop(&mut self) {
        if let Some(mut c) = connect(&self.root) {
            let _ = c.request("shutdown", json!({}));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn start(name: &str) -> Engine {
    let root = std::env::temp_dir().join(format!("cs-engine-upgrade-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let log = std::fs::File::create(root.join("engine.log")).unwrap();
    let child = Command::new(env!("CARGO_BIN_EXE_cs-engine"))
        .args(["serve", "--data-dir"])
        .arg(&root)
        .args(["--idle-minutes", "5", "--app-version", "1.0.0"])
        .env_remove("COMMANDSLATE_DATA_DIR")
        .stdin(Stdio::null())
        .stdout(log.try_clone().unwrap())
        .stderr(log)
        .spawn()
        .unwrap();
    let engine = Engine { child, root };
    let by = Instant::now() + Duration::from_secs(20);
    while connect(&engine.root).is_none() {
        assert!(Instant::now() < by, "the engine never answered: {}", engine.log());
        std::thread::sleep(Duration::from_millis(100));
    }
    engine
}

impl Engine {
    fn log(&self) -> String {
        std::fs::read_to_string(self.root.join("engine.log")).unwrap_or_default()
    }
}

struct Conn {
    stream: TcpStream,
    reader: FrameReader,
    next_id: i64,
    seen: VecDeque<Frame>,
    welcome: Map<String, Value>,
}

fn connect(root: &Path) -> Option<Conn> {
    let endpoint = read_endpoint(root.to_str()?)?;
    let stream = TcpStream::connect(("127.0.0.1", endpoint.port)).ok()?;
    stream.set_read_timeout(Some(Duration::from_millis(200))).ok()?;
    let mut conn = Conn { stream, reader: FrameReader::default(), next_id: 1, seen: VecDeque::new(), welcome: Map::new() };
    let welcome = conn.request("hello", json!({"protocolVersion": PROTOCOL_VERSION, "token": endpoint.token}))?;
    (welcome.get("type")? == "welcome").then_some(())?;
    conn.welcome = welcome;
    Some(conn)
}

impl Conn {
    fn read(&mut self) -> Option<()> {
        let mut buf = [0u8; 65536];
        match self.stream.read(&mut buf) {
            Ok(0) => None,
            Ok(n) => {
                self.seen.extend(self.reader.add(&buf[..n]).ok()?);
                Some(())
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Some(()),
            Err(_) => None,
        }
    }

    fn request(&mut self, kind: &str, fields: Value) -> Option<Map<String, Value>> {
        let id = self.next_id;
        self.next_id += 1;
        let mut message = json!({"type": kind, "id": id});
        message.as_object_mut()?.extend(fields.as_object()?.clone());
        self.stream.write_all(&control_frame(&message)).ok()?;
        let by = Instant::now() + Duration::from_secs(20);
        while Instant::now() < by {
            if let Some(at) = self.seen.iter().position(|f| f.json().is_some_and(|m| m.get("id") == Some(&json!(id)))) {
                return self.seen.remove(at)?.json();
            }
            self.read()?;
        }
        None
    }

    fn input(&mut self, sid: &str, data: &[u8]) {
        self.stream.write_all(&session_frame(FRAME_INPUT, sid, data)).unwrap();
    }

    /// Everything [sid] has printed since the last look, until it holds [want].
    fn output_until(&mut self, sid: &str, want: &str, within: Duration) -> String {
        let mut text = String::new();
        let by = Instant::now() + within;
        while Instant::now() < by {
            while let Some(frame) = self.seen.pop_front() {
                match frame.kind {
                    FRAME_OUTPUT => {
                        if let Some((id, data)) = frame.session_payload().filter(|(id, _)| id == sid) {
                            let _ = id;
                            text.push_str(&String::from_utf8_lossy(data));
                        }
                    }
                    FRAME_LINES => {
                        if let Some((_, lines)) = frame.lines_payload().filter(|(id, _)| id == sid) {
                            for line in lines {
                                text.push_str(&String::from_utf8_lossy(&line.bytes));
                                text.push('\n');
                            }
                        }
                    }
                    _ => {}
                }
            }
            if text.contains(want) {
                return text;
            }
            if self.read().is_none() {
                break;
            }
        }
        text
    }
}

fn key(pane: &str) -> Value {
    json!({"boardDir": "/tmp/upgrade-test-board", "paneId": pane})
}

#[test]
fn an_upgrade_execs_in_place_and_hands_on_its_sessions() {
    let engine = start("inplace");
    let mut c = connect(&engine.root).unwrap();
    let pid = c.welcome["pid"].clone();

    let pty = c
        .request(
            "spawn",
            json!({"key": key("term"), "commandLine": "i=0; while true; do i=$((i+1)); echo tick-$i; sleep 0.2; done", "cols": 90, "rows": 20}),
        )
        .unwrap();
    let pty_sid = pty["sessionId"].as_str().unwrap().to_string();
    let pipe =
        c.request("spawnPipe", json!({"key": key("pipe"), "executable": "/bin/sh", "args": ["-c", "while read l; do echo got-$l; done"]})).unwrap();
    let pipe_sid = pipe["sessionId"].as_str().unwrap().to_string();
    assert!(c.output_until(&pty_sid, "tick-2", Duration::from_secs(10)).contains("tick-2"));
    c.input(&pipe_sid, b"before\n");
    assert!(c.output_until(&pipe_sid, "got-before", Duration::from_secs(10)).contains("got-before"));

    let asked = c.request("upgrade", json!({"executable": env!("CARGO_BIN_EXE_cs-engine"), "version": "9.9.9"})).unwrap();
    assert_eq!(asked["state"], "waiting", "{asked:?}");
    // The exec closes the connection.
    let by = Instant::now() + Duration::from_secs(30);
    while c.read().is_some() {
        assert!(Instant::now() < by, "the engine never handed over: {}", engine.log());
    }

    let by = Instant::now() + Duration::from_secs(20);
    let mut c = loop {
        if let Some(c) = connect(&engine.root).filter(|c| c.welcome["daemonVersion"] == "9.9.9") {
            break c;
        }
        assert!(Instant::now() < by, "the new engine never answered: {}", engine.log());
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(c.welcome["pid"], pid, "an upgrade keeps the pid");

    let listed = c.request("list", json!({})).unwrap();
    let sessions = listed["sessions"].as_array().unwrap();
    let running = |sid: &str| sessions.iter().any(|s| s["sessionId"] == sid && s["running"] == true);
    assert!(running(&pty_sid) && running(&pipe_sid), "{listed:?}");

    // The terminal's screen so far comes back, and it carries on.
    let attached = c.request("attach", json!({"sessionId": pty_sid})).unwrap();
    assert_eq!(attached["type"], "attached", "{attached:?}");
    let seen = c.output_until(&pty_sid, "tick-1\r", Duration::from_secs(5));
    assert!(seen.contains("tick-1\r"), "the ring was handed on: {seen:?}");
    let last: u32 = seen.rsplit("tick-").next().and_then(|t| t.trim().parse().ok()).unwrap_or(0);
    let next = format!("tick-{}", last + 2);
    assert!(c.output_until(&pty_sid, &next, Duration::from_secs(10)).contains(&next), "the terminal kept running");

    // The pipe still takes input, and its lines so far are kept.
    let attached = c.request("attach", json!({"sessionId": pipe_sid})).unwrap();
    assert_eq!(attached["type"], "attached", "{attached:?}");
    assert!(c.output_until(&pipe_sid, "got-before", Duration::from_secs(5)).contains("got-before"));
    c.input(&pipe_sid, b"after\n");
    assert!(c.output_until(&pipe_sid, "got-after", Duration::from_secs(10)).contains("got-after"), "{}", engine.log());

    assert!(!engine.root.join("engine-upgrade.json").exists(), "the hand-over, with its token, is gone");
}

#[test]
fn a_build_that_cannot_take_the_sessions_is_refused() {
    let engine = start("refused");
    let mut c = connect(&engine.root).unwrap();
    // A build that says no format: `true`, wherever this system keeps it.
    let silent = ["/usr/bin/true", "/bin/true"].into_iter().find(|p| std::path::Path::new(p).is_file()).unwrap();
    let asked = c.request("upgrade", json!({"executable": silent, "version": "9.9.9"})).unwrap();
    assert_eq!(asked["code"], "upgradeUnsupported", "{asked:?}");
    let same = c.request("upgrade", json!({"executable": env!("CARGO_BIN_EXE_cs-engine"), "version": "1.0.0"})).unwrap();
    assert_eq!(same["state"], "current", "{same:?}");
}
