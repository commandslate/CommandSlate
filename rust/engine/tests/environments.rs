//! Integration tests for LAN environments (`env1`):
//! - LAN listener off by default + kill switch dropping active LAN clients
//! - Single-use, expiring pairing codes (wrong/stale/reused refused)
//! - Per-device token auth, loopback token rejected on LAN, device revocation
//! - TLS certificate fingerprint pinning & mismatch refusal
//! - Protocol version mismatch refusal
//! - Space mirroring idempotent by `sharedId`, rename sync, read-only guard on host,
//!   orphaned repo preservation
//! - Auto-clone into `<reposRoot>/<space>/<repo>` with progress + reuse on second run
//! - Pre-flight refusals: no remote, local-only branch, unpushed commits

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use cs_engine::environments::{
    discovery_probe, hex, pairing_sas, sha256_hex, unhex, PinnedCertVerifier, DISCOVERY_PROBE_BYTES, NEARBY_MAX_TRIES, NEARBY_NONCE_BYTES,
};
use cs_engine::protocol::{control_frame, session_frame, FrameReader, FRAME_INPUT, FRAME_OUTPUT, PROTOCOL_VERSION};
use cs_engine::server::{Config, Engine};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

struct TempDir(PathBuf);
impl TempDir {
    fn new(prefix: &str) -> Self {
        let id: u64 = rand::random();
        let dir = std::env::temp_dir().join(format!("cs-env-test-{prefix}-{id:016x}"));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct WirePeer<S> {
    stream: S,
    reader: FrameReader,
    next_id: i64,
    pub notices: Vec<Value>,
}

impl<S: AsyncRead + AsyncWrite + Unpin> WirePeer<S> {
    fn new(stream: S) -> Self {
        Self { stream, reader: FrameReader::default(), next_id: 1, notices: Vec::new() }
    }

    async fn ask(&mut self, body: Value) -> Result<Value, String> {
        let id = self.send(body).await?;
        self.answer_to(id).await
    }

    /// Sends a request whose answer is waited for later (`answer_to`).
    async fn send(&mut self, mut body: Value) -> Result<i64, String> {
        let id = self.next_id;
        self.next_id += 1;
        body["id"] = json!(id);
        let frame = control_frame(&body);
        self.stream.write_all(&frame).await.map_err(|e| format!("write: {e}"))?;
        Ok(id)
    }

    async fn answer_to(&mut self, id: i64) -> Result<Value, String> {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            while let Some(frame) = self.reader.next_frame().map_err(|e| format!("bad frame {}", e.0))? {
                if let Some(map) = frame.json() {
                    let msg = Value::Object(map);
                    if msg.get("id").and_then(Value::as_i64) == Some(id) {
                        return Ok(msg);
                    }
                    self.notices.push(msg);
                }
            }
            let n = tokio::time::timeout(Duration::from_secs(10), self.stream.read(&mut buf))
                .await
                .map_err(|_| "timeout reading reply".to_string())?
                .map_err(|e| format!("read: {e}"))?;
            if n == 0 {
                return Err("eof".into());
            }
            self.reader.push(&buf[..n]);
        }
    }

    /// Sends an input frame under a session (or tunnel) id.
    async fn input(&mut self, id: &str, data: &[u8]) {
        self.stream.write_all(&session_frame(FRAME_INPUT, id, data)).await.unwrap();
    }

    /// Reads until `done` holds of the output gathered under `id` and the notices so far.
    async fn read_until(&mut self, id: &str, done: impl Fn(&[u8], &[Value]) -> bool) -> Vec<u8> {
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            while let Some(frame) = self.reader.next_frame().unwrap() {
                if frame.kind == FRAME_OUTPUT {
                    if let Some((sid, data)) = frame.session_payload() {
                        if sid == id {
                            out.extend_from_slice(data);
                        }
                    }
                } else if let Some(map) = frame.json() {
                    self.notices.push(Value::Object(map));
                }
            }
            if done(&out, &self.notices) {
                return out;
            }
            let n = tokio::time::timeout(Duration::from_secs(10), self.stream.read(&mut buf)).await.expect("timeout reading").unwrap();
            assert!(n > 0, "eof");
            self.reader.push(&buf[..n]);
        }
    }

    async fn expect_closed(&mut self) -> bool {
        let mut buf = [0u8; 1024];
        matches!(tokio::time::timeout(Duration::from_secs(3), self.stream.read(&mut buf)).await, Ok(Ok(0)) | Ok(Err(_)))
    }
}

async fn connect_loopback(engine: &Engine) -> WirePeer<TcpStream> {
    let ep = engine.endpoint().expect("engine started");
    let stream = TcpStream::connect(("127.0.0.1", ep.port)).await.unwrap();
    let mut peer = WirePeer::new(stream);
    let welcome = peer.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "token": ep.token})).await.unwrap();
    assert_eq!(welcome["type"], "welcome");
    peer
}

async fn connect_lan_tls(host: &str, port: u16, expected_fp: &str) -> Result<WirePeer<tokio_rustls::client::TlsStream<TcpStream>>, String> {
    let tcp = TcpStream::connect((host, port)).await.map_err(|e| format!("tcp: {e}"))?;
    let cfg = Arc::new(PinnedCertVerifier::client_config(expected_fp));
    let connector = TlsConnector::from(cfg);
    let server_name = rustls::pki_types::ServerName::try_from("commandslate.local".to_string()).unwrap();
    let tls = connector.connect(server_name, tcp).await.map_err(|e| format!("tls: {e}"))?;
    Ok(WirePeer::new(tls))
}

fn decode_pairing_code(code: &str) -> Value {
    let raw = code.strip_prefix("cs-pair-v1:").expect("pairing prefix");
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw).expect("base64");
    serde_json::from_slice(&bytes).expect("json")
}

fn run_git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .output()
        .expect("git");
    assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
}

fn make_bare_remote_and_local_clone(base: &Path, name: &str) -> (PathBuf, PathBuf, String) {
    let bare = base.join(format!("{name}.git"));
    let local = base.join(name);
    fs::create_dir_all(&bare).unwrap();
    fs::create_dir_all(&local).unwrap();
    run_git(&bare, &["init", "--bare", "-b", "main"]);
    run_git(&local, &["init", "-b", "main"]);
    fs::write(local.join("README.md"), format!("# {name}\n")).unwrap();
    run_git(&local, &["add", "."]);
    run_git(&local, &["commit", "-m", "initial"]);
    let url = format!("file://{}", bare.display());
    run_git(&local, &["remote", "add", "origin", &url]);
    run_git(&local, &["push", "-u", "origin", "main"]);
    (bare, local, url)
}

#[tokio::test]
async fn lan_listener_pairing_auth_pinning_revoke_and_kill_switch() {
    let dir = TempDir::new("lan-sec");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;

    // 1. Off by default.
    let status = local.ask(json!({"type": "lanStatus"})).await.unwrap();
    assert_eq!(status["type"], "lanStatus");
    assert_eq!(status["enabled"], false);
    assert_eq!(status["listening"], false);

    // 2. Enable LAN listener on an ephemeral loopback test address.
    let configured = local
        .ask(json!({
            "type": "lanConfigure",
            "enabled": true,
            "bindAddr": "127.0.0.1:0",
            "reposRoot": dir.path().join("repos").to_string_lossy(),
        }))
        .await
        .unwrap();
    assert_eq!(configured["type"], "lanStatus");
    assert_eq!(configured["enabled"], true);
    assert_eq!(configured["listening"], true);
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    assert_eq!(fp.len(), 64);

    // 3. TLS pin mismatch is refused during handshake.
    let bad_fp = "0".repeat(64);
    let pin_err = connect_lan_tls("127.0.0.1", port, &bad_fp).await.err().expect("pin mismatch must fail");
    assert!(pin_err.contains("tls:"), "expected TLS error, got {pin_err}");

    // 4. Loopback token is REJECTED on the LAN listener.
    let loopback_token = engine.endpoint().unwrap().token;
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let err = lan
            .ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "token": loopback_token, "deviceToken": loopback_token}))
            .await
            .unwrap();
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "deviceRevoked");
    }

    // 5. Protocol version mismatch is refused with protocolMismatch.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let err = lan.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION + 99, "deviceToken": "any"})).await.unwrap();
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "protocolMismatch");
    }

    // 6. Pairing code: wrong secret refused, valid works once, second use refused.
    let minted = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
    assert_eq!(minted["type"], "lanPairingCode");
    let decoded = decode_pairing_code(minted["code"].as_str().unwrap());
    let secret = decoded["secret"].as_str().unwrap().to_string();

    // Wrong secret refused.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let err =
            lan.ask(json!({"type": "pair", "secret": "wrong-secret", "deviceName": "Laptop", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "pairingInvalid");
    }

    // Valid secret works once and returns per-device token.
    let (device_id, device_token) = {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let paired =
            lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Linux Laptop", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        assert_eq!(paired["type"], "paired");
        assert!(paired["capabilities"].as_array().unwrap().iter().any(|c| c == "env1"));
        (paired["deviceId"].as_str().unwrap().to_string(), paired["deviceToken"].as_str().unwrap().to_string())
    };

    // Reusing the same code fails.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let err = lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Replay", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "pairingInvalid");
    }

    // 7. Connect with device token, verify normal requests work and loopback-only admin is refused.
    let mut authed = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let welcome = authed.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": device_token})).await.unwrap();
    assert_eq!(welcome["type"], "welcome");
    let list = authed.ask(json!({"type": "list"})).await.unwrap();
    assert_eq!(list["type"], "sessions");
    let admin_refused = authed.ask(json!({"type": "lanStatus"})).await.unwrap();
    assert_eq!(admin_refused["type"], "error");

    // 8. Revoke device -> active LAN connection dropped immediately and cannot reconnect.
    let revoked = local.ask(json!({"type": "lanRevokeDevice", "deviceId": device_id})).await.unwrap();
    assert_eq!(revoked["type"], "lanStatus");
    assert_eq!(revoked["devices"].as_array().unwrap().len(), 0);
    assert!(authed.expect_closed().await, "revoked connection must drop immediately");

    {
        let mut retry = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let err = retry.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": device_token})).await.unwrap();
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "deviceRevoked");
    }

    // 9. Re-pair, connect, then flip kill switch -> active LAN client dropped, loopback unaffected.
    let minted2 = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
    let secret2 = decode_pairing_code(minted2["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
    let token2 = {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let p = lan.ask(json!({"type": "pair", "secret": secret2, "deviceName": "Laptop 2", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        p["deviceToken"].as_str().unwrap().to_string()
    };
    let mut authed2 = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    assert_eq!(authed2.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": token2})).await.unwrap()["type"], "welcome");

    // Flip kill switch OFF.
    let off = local.ask(json!({"type": "lanConfigure", "enabled": false})).await.unwrap();
    assert_eq!(off["enabled"], false);
    assert_eq!(off["listening"], false);
    assert!(authed2.expect_closed().await, "kill switch must drop active LAN clients");

    // Loopback still works!
    let still_ok = local.ask(json!({"type": "list"})).await.unwrap();
    assert_eq!(still_ok["type"], "sessions");

    engine.shutdown(true);
}

#[tokio::test]
async fn mirror_space_auto_clone_reuse_orphan_and_preflight() {
    let dir = TempDir::new("mirror-flow");
    let source_data = dir.path().join("source-data");
    let host_data = dir.path().join("host-data");
    let host_repos = dir.path().join("host-repos");
    let git_root = dir.path().join("git");
    fs::create_dir_all(&source_data).unwrap();
    fs::create_dir_all(&host_data).unwrap();
    fs::create_dir_all(&git_root).unwrap();

    let (_bare_a, local_a, url_a) = make_bare_remote_and_local_clone(&git_root, "web");
    let (_bare_b, local_b, url_b) = make_bare_remote_and_local_clone(&git_root, "api");

    // A repo with no remote for pre-flight testing.
    let no_remote = git_root.join("scratch-local");
    fs::create_dir_all(&no_remote).unwrap();
    run_git(&no_remote, &["init", "-b", "main"]);
    fs::write(no_remote.join("a.txt"), "hi").unwrap();
    run_git(&no_remote, &["add", "."]);
    run_git(&no_remote, &["commit", "-m", "local only"]);

    let source_engine = Engine::new(Config {
        data_root: source_data.to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    source_engine.start().await.unwrap();
    let mut source = connect_loopback(&source_engine).await;

    let host_engine = Engine::new(Config {
        data_root: host_data.to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    host_engine.start().await.unwrap();
    let mut host = connect_loopback(&host_engine).await;
    host.ask(json!({"type": "lanConfigure", "enabled": false, "reposRoot": host_repos.to_string_lossy()})).await.unwrap();

    // Create workspace on source with two repos.
    let created = source
        .ask(json!({
            "type": "createWorkspace",
            "name": "Acme",
            "folders": [local_a.to_string_lossy(), local_b.to_string_lossy()],
        }))
        .await
        .unwrap();
    assert_eq!(created["type"], "workspace");
    let source_ws_dir = created["workspace"]["workspaceDir"].as_str().unwrap().to_string();

    // Ensure sharedId returns shareable definition with no local paths.
    let def = source.ask(json!({"type": "ensureSharedId", "workspaceDir": source_ws_dir})).await.unwrap();
    assert_eq!(def["type"], "workspaceShareDef");
    let shared_id = def["sharedId"].as_str().unwrap().to_string();
    assert!(!shared_id.is_empty());
    assert_eq!(def["repos"].as_array().unwrap().len(), 2);

    // Mirror to host (first time). An app open there watches, and is told its list of spaces changed.
    host.ask(json!({"type": "watchThreads"})).await.unwrap();
    let mirrored = host
        .ask(json!({
            "type": "mirrorWorkspace",
            "sharedId": shared_id,
            "name": def["name"],
            "sourceName": "MacBook Pro",
            "repos": def["repos"],
        }))
        .await
        .unwrap();
    assert_eq!(mirrored["type"], "workspaceMirrored");
    let host_ws_dir = mirrored["workspaceDir"].as_str().unwrap().to_string();
    assert!(host.notices.iter().any(|n| n["type"] == "workspacesChanged" && n["workspaceDir"] == host_ws_dir.as_str()));
    assert_eq!(mirrored["mirroredFrom"], "MacBook Pro");
    let repos = mirrored["repos"].as_array().unwrap();
    assert_eq!(repos.len(), 2);
    assert!(repos.iter().all(|r| r["cloned"] == false));
    assert!(repos[0]["path"].as_str().unwrap().starts_with(host_repos.to_string_lossy().as_ref()));

    // A file a chat here shows is read by the computer that watches it; nothing else on this disk is.
    let shown = Path::new(&host_ws_dir).join("threads").join("t-1").join("shown");
    std::fs::create_dir_all(&shown).unwrap();
    std::fs::write(shown.join("mock.png"), b"\x89PNG-bytes").unwrap();
    let read = host.ask(json!({"type": "readShownFile", "path": shown.join("mock.png").to_string_lossy()})).await.unwrap();
    assert_eq!(read["type"], "shownFileData");
    assert_eq!(read["mime"], "image/png");
    assert_eq!(read["base64"], "iVBORy1ieXRlcw==");
    // A copy already held is checked, not fetched again, until the file changes.
    let stamp = read["stamp"].as_str().unwrap().to_string();
    let same = host.ask(json!({"type": "readShownFile", "path": shown.join("mock.png").to_string_lossy(), "unlessStamp": stamp})).await.unwrap();
    assert_eq!((same["unchanged"].clone(), same["base64"].clone(), same["stamp"].clone()), (json!(true), json!(""), json!(stamp)));
    std::fs::write(shown.join("mock.png"), b"\x89PNG-redrawn").unwrap();
    let redrawn = host.ask(json!({"type": "readShownFile", "path": shown.join("mock.png").to_string_lossy(), "unlessStamp": stamp})).await.unwrap();
    assert!(redrawn.get("unchanged").is_none());
    assert_eq!(redrawn["base64"], "iVBORy1yZWRyYXdu");
    assert_ne!(redrawn["stamp"], json!(stamp));
    std::fs::write(host_data.join("secret.txt"), "no").unwrap();
    let outside = host.ask(json!({"type": "readShownFile", "path": host_data.join("secret.txt").to_string_lossy()})).await.unwrap();
    assert_eq!(outside["type"], "error");

    // Host cannot edit mirrored space definition.
    let edit_refused = host.ask(json!({"type": "updateWorkspace", "workspaceDir": host_ws_dir, "displayName": "Hacked"})).await.unwrap();
    assert_eq!(edit_refused["type"], "error");
    assert_eq!(edit_refused["code"], "mirroredWorkspace");

    // Prepare mirrored repos -> clones both repos with progress notices.
    let prepared = host.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": host_ws_dir})).await.unwrap();
    assert_eq!(prepared["type"], "mirroredReposPrepared");
    assert!(prepared["repos"].as_array().unwrap().iter().all(|r| r["cloned"] == true));
    assert!(host.notices.iter().any(|n| n["type"] == "cloneProgress" && n["phase"] == "cloning"));
    assert!(host.notices.iter().any(|n| n["type"] == "cloneProgress" && n["phase"] == "done"));

    // Second prepare reuses clones (fetches instead of cloning).
    host.notices.clear();
    let prepared2 = host.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": host_ws_dir})).await.unwrap();
    assert_eq!(prepared2["type"], "mirroredReposPrepared");
    assert!(host.notices.iter().any(|n| n["type"] == "cloneProgress" && n["phase"] == "fetching"));
    assert!(!host.notices.iter().any(|n| n["type"] == "cloneProgress" && n["phase"] == "cloning"));

    // Rename space on source and mirror again -> idempotent by sharedId, keeps same workspaceDir.
    let mirrored_renamed = host
        .ask(json!({
            "type": "mirrorWorkspace",
            "sharedId": shared_id,
            "name": "Acme",
            "displayName": "Acme Renamed",
            "sourceName": "MacBook Pro",
            "repos": [{"name": "web", "remoteUrl": url_a, "defaultBranch": "main"}],
        }))
        .await
        .unwrap();
    assert_eq!(mirrored_renamed["workspaceDir"], host_ws_dir);
    // Removed repo `api` is marked orphaned and its clone on disk is NOT deleted.
    let api_state = mirrored_renamed["repos"].as_array().unwrap().iter().find(|r| r["name"] == "api").expect("orphaned repo listed");
    assert_eq!(api_state["orphaned"], true);
    assert!(Path::new(api_state["path"].as_str().unwrap()).join(".git").exists(), "orphaned clone must stay on disk");

    // Pre-flight checks on source:
    // 1. Clean pushed branch -> ok
    let pf_ok = source
        .ask(json!({"type": "preflightRemoteThread", "workspaceDir": source_ws_dir, "folders": [local_a.to_string_lossy()], "baseBranch": "main"}))
        .await
        .unwrap();
    assert_eq!(pf_ok["ok"], true);

    // 2. Repo with no remote -> no_remote
    let pf_no_remote = source
        .ask(json!({"type": "preflightRemoteThread", "workspaceDir": source_ws_dir, "folders": [no_remote.to_string_lossy()], "baseBranch": "main"}))
        .await
        .unwrap();
    assert_eq!(pf_no_remote["ok"], false);
    assert_eq!(pf_no_remote["repos"][0]["status"], "no_remote");

    // 3. Local-only branch not on remote -> branch_not_on_remote
    run_git(&local_a, &["checkout", "-b", "local-only"]);
    let pf_local_branch = source
        .ask(json!({"type": "preflightRemoteThread", "workspaceDir": source_ws_dir, "folders": [local_a.to_string_lossy()], "baseBranch": "local-only"}))
        .await
        .unwrap();
    assert_eq!(pf_local_branch["ok"], false);
    assert_eq!(pf_local_branch["repos"][0]["status"], "branch_not_on_remote");

    // 4. Unpushed commit on main -> unpushed_commits
    run_git(&local_a, &["checkout", "main"]);
    fs::write(local_a.join("unpushed.txt"), "local work").unwrap();
    run_git(&local_a, &["add", "."]);
    run_git(&local_a, &["commit", "-m", "unpushed"]);
    let pf_unpushed = source
        .ask(json!({"type": "preflightRemoteThread", "workspaceDir": source_ws_dir, "folders": [local_a.to_string_lossy()], "baseBranch": "main"}))
        .await
        .unwrap();
    assert_eq!(pf_unpushed["ok"], false);
    assert_eq!(pf_unpushed["repos"][0]["status"], "unpushed_commits");
    assert_eq!(pf_unpushed["repos"][0]["aheadCount"], 1);
    let _ = url_b;

    source_engine.shutdown(true);
    host_engine.shutdown(true);
}

/// A device revoked while its connection is busy serving requests is still
/// dropped: the revoke must not depend on the connection waiting for a frame
/// at that instant.
#[tokio::test]
async fn revoke_drops_a_connection_that_is_mid_request() {
    let dir = TempDir::new("revoke-busy");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let on = local.ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0"})).await.unwrap();
    assert_eq!(on["listening"], true);
    let port = on["port"].as_u64().unwrap() as u16;
    let fp = on["fingerprint"].as_str().unwrap().to_string();

    for round in 0..5 {
        let minted = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
        let secret = decode_pairing_code(minted["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
        let paired = {
            let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
            lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Busy", "protocolVersion": PROTOCOL_VERSION})).await.unwrap()
        };
        let mut busy = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let welcome = busy.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": paired["deviceToken"]})).await.unwrap();
        assert_eq!(welcome["type"], "welcome");

        // A burst of requests keeps the connection's loop inside `dispatch` while the revoke lands.
        let mut burst = Vec::new();
        for id in 0..400 {
            burst.extend_from_slice(&control_frame(&json!({"type": "stats", "id": 1000 + id})));
        }
        busy.stream.write_all(&burst).await.unwrap();
        let revoked = local.ask(json!({"type": "lanRevokeDevice", "deviceId": paired["deviceId"]})).await.unwrap();
        assert_eq!(revoked["devices"].as_array().unwrap().len(), 0);

        let closed = tokio::time::timeout(Duration::from_secs(5), async {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match busy.stream.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
        })
        .await;
        assert!(closed.is_ok(), "round {round}: a revoked device's busy connection must be dropped");
    }

    engine.shutdown(true);
}

fn origin_of(clone: &str) -> String {
    let out = Command::new("git").args(["remote", "get-url", "origin"]).current_dir(clone).output().expect("git");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

async fn workspace_entry(peer: &mut WirePeer<TcpStream>, workspace_dir: &str) -> Value {
    let listed = peer.ask(json!({"type": "workspaces"})).await.unwrap();
    listed["workspaces"].as_array().expect("workspaces listed").iter().find(|w| w["workspaceDir"] == workspace_dir).cloned().unwrap_or(Value::Null)
}

/// A mirror never replaces a space its computer owns, a mirrored space is not
/// shared onward, repos and spaces of one name get their own folders, and a
/// failed clone keeps the repos prepared before it.
#[tokio::test]
async fn mirror_ownership_name_collisions_and_partial_prepare() {
    let dir = TempDir::new("mirror-guards");
    let source_data = dir.path().join("source-data");
    let host_data = dir.path().join("host-data");
    let host_repos = dir.path().join("host-repos");
    fs::create_dir_all(&source_data).unwrap();
    fs::create_dir_all(&host_data).unwrap();
    // Two repos with the same folder name under different owners.
    let (_, local_acme, url_acme) = make_bare_remote_and_local_clone(&dir.path().join("git/acme"), "utils");
    let (_, _local_other, url_other) = make_bare_remote_and_local_clone(&dir.path().join("git/other"), "utils");

    let config =
        |data: &Path| Config { data_root: data.to_string_lossy().into_owned(), version: "0.4.8-test".into(), idle_shutdown: Duration::from_secs(60) };
    let source_engine = Engine::new(config(&source_data));
    source_engine.start().await.unwrap();
    let mut source = connect_loopback(&source_engine).await;
    let host_engine = Engine::new(config(&host_data));
    host_engine.start().await.unwrap();
    let mut host = connect_loopback(&host_engine).await;
    host.ask(json!({"type": "lanConfigure", "enabled": false, "reposRoot": host_repos.to_string_lossy()})).await.unwrap();

    let created = source.ask(json!({"type": "createWorkspace", "name": "Acme", "folders": [local_acme.to_string_lossy()]})).await.unwrap();
    let source_ws_dir = created["workspace"]["workspaceDir"].as_str().unwrap().to_string();
    let def = source.ask(json!({"type": "ensureSharedId", "workspaceDir": source_ws_dir})).await.unwrap();
    let shared_id = def["sharedId"].as_str().unwrap().to_string();

    // The owner's own space is neither rewritten nor removed by a mirror of it sent back.
    for removed in [false, true] {
        let refused = source
            .ask(json!({"type": "mirrorWorkspace", "sharedId": shared_id, "name": "Taken over", "sourceName": "Laptop", "repos": [], "removed": removed}))
            .await
            .unwrap();
        assert_eq!(refused["type"], "error", "removed={removed}");
        assert_eq!(refused["code"], "mirroredWorkspace");
    }
    let kept = workspace_entry(&mut source, &source_ws_dir).await;
    assert_eq!(kept["name"], "Acme");
    assert_eq!(kept["folders"], json!([local_acme.to_string_lossy()]));
    assert!(kept.get("mirroredFrom").is_none());

    // Same folder name, different remotes: a clone each, each of its own repo.
    let repos = json!([
        {"name": "utils", "remoteUrl": url_acme, "defaultBranch": "main"},
        {"name": "utils", "remoteUrl": url_other, "defaultBranch": "main"},
    ]);
    let mirrored = host
        .ask(json!({"type": "mirrorWorkspace", "sharedId": shared_id, "name": "Acme", "sourceName": "MacBook Pro", "repos": repos}))
        .await
        .unwrap();
    assert_eq!(mirrored["type"], "workspaceMirrored");
    let host_ws_dir = mirrored["workspaceDir"].as_str().unwrap().to_string();
    let paths: Vec<String> = mirrored["repos"].as_array().unwrap().iter().map(|r| r["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(paths.len(), 2);
    assert_ne!(paths[0], paths[1], "two repos named utils must not share a clone path");
    let prepared = host.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": host_ws_dir})).await.unwrap();
    assert_eq!(prepared["type"], "mirroredReposPrepared");
    for repo in prepared["repos"].as_array().unwrap() {
        assert_eq!(origin_of(repo["path"].as_str().unwrap()), repo["remoteUrl"].as_str().unwrap());
    }
    // Sent again, each keeps its path and reads as cloned.
    let again = host
        .ask(json!({"type": "mirrorWorkspace", "sharedId": shared_id, "name": "Acme", "sourceName": "MacBook Pro", "repos": repos}))
        .await
        .unwrap();
    let again_paths: Vec<String> = again["repos"].as_array().unwrap().iter().map(|r| r["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(again_paths, paths);
    assert!(again["repos"].as_array().unwrap().iter().all(|r| r["cloned"] == true));

    // The host's copy is not shared onward under the owner's sharedId.
    let onward = host.ask(json!({"type": "ensureSharedId", "workspaceDir": host_ws_dir})).await.unwrap();
    assert_eq!(onward["type"], "error");
    assert_eq!(onward["code"], "mirroredWorkspace");

    // Another space of the same name has its own folder, and a clone that
    // fails after one that worked still leaves that one linked.
    let missing = format!("file://{}", dir.path().join("git/none/gone.git").display());
    let second = host
        .ask(json!({
            "type": "mirrorWorkspace",
            "sharedId": "ws-second",
            "name": "Acme",
            "sourceName": "MacBook Pro",
            "repos": [{"name": "utils", "remoteUrl": url_acme}, {"name": "gone", "remoteUrl": missing}],
        }))
        .await
        .unwrap();
    assert_eq!(second["type"], "workspaceMirrored");
    assert_ne!(second["root"], mirrored["root"], "two spaces named Acme must not share a root");
    let second_ws_dir = second["workspaceDir"].as_str().unwrap().to_string();
    host.notices.clear();
    let failed = host.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": second_ws_dir})).await.unwrap();
    assert_eq!(failed["type"], "error");
    assert!(host.notices.iter().any(|n| n["type"] == "cloneProgress" && n["phase"] == "error" && n["repo"] == "gone"));
    let good_path = second["repos"].as_array().unwrap().iter().find(|r| r["name"] == "utils").unwrap()["path"].as_str().unwrap().to_string();
    let linked = workspace_entry(&mut host, &second_ws_dir).await;
    assert_eq!(linked["folders"], json!([good_path]), "the repo cloned before the failure stays linked");

    source_engine.shutdown(true);
    host_engine.shutdown(true);
}

/// A project both computers set up for themselves is one: told by its repos in
/// either direction, worked on in the checkouts already there, and never
/// renamed, given an icon or emptied by the other computer. One that only
/// looks alike is mirrored, as before.
#[tokio::test]
async fn a_project_set_up_on_both_computers_is_linked_not_mirrored() {
    let dir = TempDir::new("own-spaces");
    let git = dir.path().join("git");
    let (_, web_a, url_web) = make_bare_remote_and_local_clone(&git, "web");
    let (_, _, url_api) = make_bare_remote_and_local_clone(&git, "api");
    let (_, other, _) = make_bare_remote_and_local_clone(&git, "other");
    let laptop_code = dir.path().join("laptop/code");
    fs::create_dir_all(&laptop_code).unwrap();
    let web_b = laptop_code.join("my-web");
    run_git(&laptop_code, &["clone", &url_web, "my-web"]);

    let mut peers = Vec::new();
    let mut engines = Vec::new();
    for name in ["desk", "laptop"] {
        let data = dir.path().join(format!("{name}-data"));
        fs::create_dir_all(&data).unwrap();
        let engine = Engine::new(Config {
            data_root: data.to_string_lossy().into_owned(),
            version: "0.4.8-test".into(),
            idle_shutdown: Duration::from_secs(60),
        });
        engine.start().await.unwrap();
        let mut peer = connect_loopback(&engine).await;
        let repos_root = dir.path().join(format!("{name}-mirrors"));
        peer.ask(json!({"type": "lanConfigure", "enabled": false, "reposRoot": repos_root.to_string_lossy()})).await.unwrap();
        peers.push(peer);
        engines.push(engine);
    }
    let mut laptop = peers.pop().unwrap();
    let mut desk = peers.pop().unwrap();
    async fn made<S: AsyncRead + AsyncWrite + Unpin>(on: &mut WirePeer<S>, name: &str, folder: &Path) -> (String, Value) {
        let made = on.ask(json!({"type": "createWorkspace", "name": name, "folders": [folder.to_string_lossy()]})).await.unwrap();
        let ws = made["workspace"]["workspaceDir"].as_str().unwrap().to_string();
        let def = on.ask(json!({"type": "ensureSharedId", "workspaceDir": ws})).await.unwrap();
        (ws, def)
    }
    let sent = |def: &Value, from: &str, more: Value| {
        let mut body =
            json!({"type": "mirrorWorkspace", "sharedId": def["sharedId"], "name": def["name"], "sourceName": from, "repos": def["repos"]});
        body.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        body
    };
    let (desk_ws, desk_def) = made(&mut desk, "command-slate", &web_a).await;

    // Nothing there yet: asked only to look, the laptop makes nothing.
    let before = laptop.ask(json!({"type": "workspaces"})).await.unwrap()["workspaces"].as_array().unwrap().len();
    let looked = laptop.ask(sent(&desk_def, "Desk", json!({"links": true, "linkOnly": true}))).await.unwrap();
    assert_eq!((looked["type"].as_str(), looked["workspaceDir"].as_str()), (Some("workspaceMirrored"), Some("")));
    assert_eq!(laptop.ask(json!({"type": "workspaces"})).await.unwrap()["workspaces"].as_array().unwrap().len(), before);

    // Another name, the same repos: the laptop's own, in either direction, with its own checkout.
    let (laptop_ws, laptop_def) = made(&mut laptop, "Slate", &web_b).await;
    let linked = laptop.ask(sent(&desk_def, "Desk", json!({"links": true, "icon": ""}))).await.unwrap();
    assert_eq!((linked["linked"].clone(), linked["workspaceDir"].as_str()), (json!(true), Some(laptop_ws.as_str())));
    let same = |a: &Value, b: &Path| fs::canonicalize(a.as_str().unwrap()).unwrap() == fs::canonicalize(b).unwrap();
    assert!(same(&linked["repos"][0]["path"], &web_b));
    assert_eq!(linked["repos"][0]["cloned"], true);
    let back = desk.ask(sent(&laptop_def, "Laptop", json!({"links": true}))).await.unwrap();
    assert_eq!((back["linked"].clone(), back["workspaceDir"].as_str()), (json!(true), Some(desk_ws.as_str())));
    let kept = laptop.ask(json!({"type": "workspaces"})).await.unwrap();
    let kept: Vec<&Value> = kept["workspaces"].as_array().unwrap().iter().filter(|w| w["threadsHome"] != true).collect();
    assert_eq!(kept.len(), 1, "no copy was made");
    assert_eq!((kept[0]["name"].as_str(), kept[0]["linkedIds"].clone()), (Some("Slate"), json!([desk_def["sharedId"]])));
    assert!(kept[0].get("mirroredFrom").is_none());

    // A repo only the desk has is cloned beside the laptop's own once a thread needs it; the rest stay where they are.
    let mut grown = desk_def.clone();
    grown["repos"].as_array_mut().unwrap().push(json!({"name": "api", "remoteUrl": url_api}));
    let linked = laptop.ask(sent(&grown, "Desk", json!({"links": true}))).await.unwrap();
    assert_eq!((linked["workspaceDir"].as_str(), linked["repos"][1]["cloned"].clone()), (Some(laptop_ws.as_str()), json!(false)));
    let prepared = laptop.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": laptop_ws, "repoUrls": [url_web, url_api]})).await.unwrap();
    assert_eq!(prepared["type"], "mirroredReposPrepared", "{prepared}");
    assert!(same(&prepared["repos"][0]["path"], &web_b));
    assert!(same(&prepared["repos"][1]["path"], &laptop_code.join("api")));
    assert_eq!(workspace_entry(&mut laptop, &laptop_ws).await["folders"].as_array().unwrap().len(), 2);

    // The same name over other repos is another project, and a sender that does not know of links gets its mirror.
    let (_, other_def) = made(&mut desk, "Slate", &other).await;
    let mirrored = laptop.ask(sent(&other_def, "Desk", json!({"links": true}))).await.unwrap();
    assert!(mirrored.get("linked").is_none() && mirrored["workspaceDir"] != laptop_ws.as_str());
    let old = laptop.ask(sent(&desk_def, "Desk", json!({}))).await.unwrap();
    assert!(old.get("linked").is_none() && old["workspaceDir"] != laptop_ws.as_str());
    // That mirror has no thread, so the laptop's own is the answer again and the mirror leaves its list.
    let again = laptop.ask(sent(&desk_def, "Desk", json!({"links": true}))).await.unwrap();
    assert_eq!(again["workspaceDir"], laptop_ws.as_str());
    assert_eq!(workspace_entry(&mut laptop, old["workspaceDir"].as_str().unwrap()).await["hidden"], true);
    // With an open thread in it, it is kept.
    let old_ws = old["workspaceDir"].as_str().unwrap().to_string();
    let thread = laptop.ask(json!({"type": "createThread", "workspaceDir": old_ws, "title": "t"})).await.unwrap();
    assert_eq!(thread["type"], "thread", "{thread}");
    let held = laptop.ask(sent(&desk_def, "Desk", json!({"links": true}))).await.unwrap();
    assert_eq!(held["workspaceDir"], old_ws.as_str());

    // The project removed on the desk leaves the laptop's own whole.
    laptop.ask(sent(&desk_def, "Desk", json!({"removed": true}))).await.unwrap();
    let whole = workspace_entry(&mut laptop, &laptop_ws).await;
    assert!(whole.get("linkedIds").is_none() && web_b.join(".git").exists());
    assert_eq!(whole["folders"].as_array().unwrap().len(), 2);

    for engine in engines {
        engine.shutdown(true);
    }
}

/// A git checkout of the host's own links to a space mirrored there, stays
/// linked when the space is mirrored again, and is dropped once it is gone
/// from disk; a space of the host's own, or a folder that is no checkout, is
/// refused.
#[tokio::test]
async fn a_host_folder_links_to_a_mirror_and_survives_the_next_mirror() {
    let dir = TempDir::new("host-folders");
    let host_data = dir.path().join("host-data");
    let host_repos = dir.path().join("host-repos");
    fs::create_dir_all(&host_data).unwrap();
    let (_, _local_web, url_web) = make_bare_remote_and_local_clone(&dir.path().join("git/acme"), "web");
    // Only the host has this one: its operator's own checkout.
    let (_, host_only, _) = make_bare_remote_and_local_clone(&dir.path().join("host-code"), "scratch");
    let host_only = host_only.to_string_lossy().into_owned();

    let config =
        |data: &Path| Config { data_root: data.to_string_lossy().into_owned(), version: "0.4.8-test".into(), idle_shutdown: Duration::from_secs(60) };
    let host_engine = Engine::new(config(&host_data));
    host_engine.start().await.unwrap();
    let mut host = connect_loopback(&host_engine).await;
    host.ask(json!({"type": "lanConfigure", "enabled": false, "reposRoot": host_repos.to_string_lossy()})).await.unwrap();

    let repos = json!([{"name": "web", "remoteUrl": url_web, "defaultBranch": "main"}]);
    let mirror = json!({"type": "mirrorWorkspace", "sharedId": "ws-acme", "name": "Acme", "sourceName": "MacBook Pro", "repos": repos});
    let mirrored = host.ask(mirror.clone()).await.unwrap();
    let ws_dir = mirrored["workspaceDir"].as_str().unwrap().to_string();
    assert_eq!(mirrored["hostFolders"], json!([]));
    host.ask(json!({"type": "prepareMirroredRepos", "workspaceDir": ws_dir})).await.unwrap();
    let clone = mirrored["repos"][0]["path"].as_str().unwrap().to_string();

    let linked = host.ask(json!({"type": "linkHostFolder", "workspaceDir": ws_dir, "folder": host_only})).await.unwrap();
    assert_eq!(linked["type"], "hostFolderLinked", "{linked}");
    assert_eq!(linked["folders"], json!([clone, host_only]));
    // Linked twice, it is listed once.
    let again = host.ask(json!({"type": "linkHostFolder", "workspaceDir": ws_dir, "folder": format!("{host_only}/")})).await.unwrap();
    assert_eq!(again["folders"], json!([clone, host_only]));

    // The source computer sends its space again: the host's own folder stays.
    let remirrored = host.ask(mirror.clone()).await.unwrap();
    assert_eq!(remirrored["hostFolders"], json!([host_only]));
    assert_eq!(workspace_entry(&mut host, &ws_dir).await["folders"], json!([clone, host_only]));

    // Gone from disk, it is not linked again.
    fs::remove_dir_all(&host_only).unwrap();
    let after = host.ask(mirror).await.unwrap();
    assert_eq!(after["hostFolders"], json!([]));
    assert_eq!(workspace_entry(&mut host, &ws_dir).await["folders"], json!([clone]));

    // Not a checkout, or not a mirror: refused.
    let plain = dir.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    let refused = host.ask(json!({"type": "linkHostFolder", "workspaceDir": ws_dir, "folder": plain.to_string_lossy()})).await.unwrap();
    assert_eq!(refused["type"], "error");
    let (_, mine, _) = make_bare_remote_and_local_clone(&dir.path().join("host-code-mine"), "mine");
    let own = host.ask(json!({"type": "createWorkspace", "name": "Mine", "folders": [mine.to_string_lossy()]})).await.unwrap();
    let own_dir = own["workspace"]["workspaceDir"].as_str().unwrap_or_else(|| panic!("{own}")).to_string();
    let (_, other, _) = make_bare_remote_and_local_clone(&dir.path().join("host-code-2"), "other");
    let refused = host.ask(json!({"type": "linkHostFolder", "workspaceDir": own_dir, "folder": other.to_string_lossy()})).await.unwrap();
    assert_eq!(refused["type"], "error");

    host_engine.shutdown(true);
}

/// A client's side of `pairNearby`: commits to a number, takes the host's,
/// and answers with the digits it would show and the reveal still to send.
async fn begin_nearby(
    lan: &mut WirePeer<tokio_rustls::client::TlsStream<TcpStream>>,
    fingerprint: &str,
    name: &str,
) -> Result<(String, Value), Value> {
    let nonce: [u8; NEARBY_NONCE_BYTES] = rand::random();
    let challenge =
        lan.ask(json!({"type": "pairNearby", "commit": sha256_hex(&nonce), "deviceName": name, "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
    if challenge["type"] != "pairNearbyChallenge" {
        return Err(challenge);
    }
    let host_nonce = unhex(challenge["hostNonce"].as_str().unwrap()).unwrap();
    let digits = pairing_sas(fingerprint, &host_nonce, &nonce);
    Ok((digits, json!({"type": "pairNearbyReveal", "requestId": challenge["requestId"], "nonce": hex(&nonce)})))
}

#[tokio::test]
async fn nearby_pairing_needs_an_open_window_matching_digits_and_the_operators_yes() {
    let dir = TempDir::new("lan-nearby");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let configured = local.ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0"})).await.unwrap();
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    assert!(configured.get("pairingOpenUntil").is_none());

    // The listener answers a discovery probe on its own port, and says no window is open.
    let probe = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let discover = |want_pairing: bool| {
        let (probe, fp) = (&probe, fp.clone());
        async move {
            let mut buf = [0u8; 1024];
            // The listener's socket binds a moment after the listener answers.
            for _ in 0..40 {
                probe.send_to(&discovery_probe(), ("127.0.0.1", port)).await.unwrap();
                if let Ok(Ok((n, _))) = tokio::time::timeout(Duration::from_millis(250), probe.recv_from(&mut buf)).await {
                    assert!(n <= DISCOVERY_PROBE_BYTES, "an answer is never larger than its probe");
                    let here: Value = serde_json::from_slice(&buf[..n]).unwrap();
                    if here["pairing"] == want_pairing {
                        assert_eq!(here["cs"], "here-v1");
                        assert_eq!(here["port"], port);
                        assert_eq!(here["fingerprint"], fp.as_str());
                        return;
                    }
                }
            }
            panic!("no discovery answer with pairing={want_pairing}");
        }
    };
    discover(false).await;
    // Anything but a whole probe is not answered: not another datagram, not
    // the bare 14-byte v1 probe (its answer was ten times its size), not a
    // cut-short or over-long one.
    let mut buf = [0u8; 1024];
    let mut long = discovery_probe();
    long.push(0);
    for other in [b"hello".to_vec(), b"cs-discover-v1".to_vec(), discovery_probe()[..100].to_vec(), long] {
        probe.send_to(&other, ("127.0.0.1", port)).await.unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(300), probe.recv_from(&mut buf)).await.is_err(), "answered {} bytes", other.len());
    }

    // 1. With no pairing window open, a nearby computer is refused outright.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let refused = begin_nearby(&mut lan, &fp, "Stranger").await.unwrap_err();
        assert_eq!(refused["code"], "pairingInvalid");
        assert!(lan.expect_closed().await);
    }

    // 2. The operator opens the window; discovery says so.
    let opened = local.ask(json!({"type": "lanCreatePairingCode"})).await.unwrap();
    assert_eq!(opened["type"], "lanPairingCode");
    discover(true).await;
    let status = local.ask(json!({"type": "lanStatus"})).await.unwrap();
    assert!(status["pairingOpenUntil"].as_i64().unwrap() > 0);
    assert!(status.get("pairingRequest").is_none(), "nothing to compare before a client has shown its number");

    // 3. A number other than the one committed to ends the request, and the operator is never asked.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let (_, mut reveal) = begin_nearby(&mut lan, &fp, "Cheat").await.unwrap();
        reveal["nonce"] = json!(hex(&[1u8; NEARBY_NONCE_BYTES]));
        let refused = lan.ask(reveal).await.unwrap();
        assert_eq!(refused["code"], "pairingInvalid");
        assert!(lan.expect_closed().await);
        assert!(local.ask(json!({"type": "lanStatus"})).await.unwrap().get("pairingRequest").is_none());
    }

    // 4. A computer that leaves part way through is forgotten.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let (_, reveal) = begin_nearby(&mut lan, &fp, "Leaver").await.unwrap();
        lan.send(reveal).await.unwrap();
        let mut waiting = Value::Null;
        for _ in 0..50 {
            waiting = local.ask(json!({"type": "lanStatus"})).await.unwrap();
            if waiting.get("pairingRequest").is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(waiting["pairingRequest"]["deviceName"], "Leaver");
        drop(lan);
        let mut gone = false;
        for _ in 0..100 {
            gone = local.ask(json!({"type": "lanStatus"})).await.unwrap().get("pairingRequest").is_none();
            if gone {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(gone, "a closed connection's request is dropped");
    }

    // 5. The real pairing: both sides derive the same digits, and nothing is granted until the operator says yes.
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let (digits, reveal) = begin_nearby(&mut lan, &fp, "Work MacBook").await.unwrap();
    let reveal_id = lan.send(reveal).await.unwrap();
    let mut asked = Value::Null;
    for _ in 0..50 {
        asked = local.ask(json!({"type": "lanStatus"})).await.unwrap()["pairingRequest"].clone();
        if !asked.is_null() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(asked["deviceName"], "Work MacBook");
    assert_eq!(asked["code"], digits.as_str(), "the host shows the digits the client derived");
    assert_eq!(local.ask(json!({"type": "lanStatus"})).await.unwrap()["devices"], json!([]), "no device before the yes");

    // While one waits on the operator, a second computer cannot take its place.
    {
        let mut other = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let refused = begin_nearby(&mut other, &fp, "Interloper").await.unwrap_err();
        assert_eq!(refused["code"], "pairingInvalid");
    }
    // Nor can anything on the LAN answer for the operator.
    {
        let mut other = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let refused = other.ask(json!({"type": "lanAnswerPairing", "requestId": asked["requestId"], "approve": true})).await.unwrap();
        assert_eq!(refused["type"], "error");
        assert!(other.expect_closed().await);
    }
    // A yes for some other request is not this one's.
    let wrong = local.ask(json!({"type": "lanAnswerPairing", "requestId": "pr-nope", "approve": true})).await.unwrap();
    assert_eq!(wrong["code"], "pairingInvalid");

    let approved = local.ask(json!({"type": "lanAnswerPairing", "requestId": asked["requestId"], "approve": true})).await.unwrap();
    assert_eq!(approved["type"], "lanStatus");
    assert_eq!(approved["devices"].as_array().unwrap().len(), 1);
    assert!(approved.get("pairingOpenUntil").is_none(), "one pairing closes the window");
    assert!(approved.get("pairingRequest").is_none());
    let paired = lan.answer_to(reveal_id).await.unwrap();
    assert_eq!(paired["type"], "paired");
    let token = paired["deviceToken"].as_str().unwrap().to_string();

    // The token works as one from a code does, and the code of the closed window does not.
    let mut authed = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let welcome = authed.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": token})).await.unwrap();
    assert_eq!(welcome["type"], "welcome");
    {
        let secret = decode_pairing_code(opened["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
        let mut late = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let refused = late.ask(json!({"type": "pair", "secret": secret, "deviceName": "Late"})).await.unwrap();
        assert_eq!(refused["code"], "pairingInvalid");
    }

    // 6. A no answers the waiting computer with a refusal and pairs nothing.
    local.ask(json!({"type": "lanCreatePairingCode"})).await.unwrap();
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let (_, reveal) = begin_nearby(&mut lan, &fp, "Unwanted").await.unwrap();
    let reveal_id = lan.send(reveal).await.unwrap();
    let mut asked = Value::Null;
    for _ in 0..50 {
        asked = local.ask(json!({"type": "lanStatus"})).await.unwrap()["pairingRequest"].clone();
        if !asked.is_null() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let refused = local.ask(json!({"type": "lanAnswerPairing", "requestId": asked["requestId"], "approve": false})).await.unwrap();
    assert_eq!(refused["devices"].as_array().unwrap().len(), 1);
    assert!(refused["pairingOpenUntil"].as_i64().is_some(), "a no leaves the window open for the right computer");
    assert_eq!(lan.answer_to(reveal_id).await.unwrap()["code"], "pairingInvalid");

    engine.shutdown(true);
}

#[tokio::test]
async fn nearby_pairing_cannot_be_drawn_again_and_again_for_matching_digits() {
    let dir = TempDir::new("lan-nearby-tries");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let configured = local.ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0"})).await.unwrap();
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    local.ask(json!({"type": "lanCreatePairingCode"})).await.unwrap();

    // One connection asks once: a second ask is another draw of the host's number.
    {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        begin_nearby(&mut lan, &fp, "Grinder").await.unwrap();
        let again = begin_nearby(&mut lan, &fp, "Grinder").await.unwrap_err();
        assert_eq!(again["code"], "pairingInvalid");
        assert!(lan.expect_closed().await);
    }
    // Fresh connections get a few draws in all, then the window closes.
    for _ in 1..NEARBY_MAX_TRIES {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        begin_nearby(&mut lan, &fp, "Grinder").await.unwrap();
    }
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let refused = begin_nearby(&mut lan, &fp, "Grinder").await.unwrap_err();
    assert_eq!(refused["code"], "pairingInvalid");
    let status = local.ask(json!({"type": "lanStatus"})).await.unwrap();
    assert!(status.get("pairingOpenUntil").is_none(), "the window closes once its draws are spent");

    // The operator reopening it gives a fresh set.
    local.ask(json!({"type": "lanCreatePairingCode"})).await.unwrap();
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    assert!(begin_nearby(&mut lan, &fp, "Work MacBook").await.is_ok());

    engine.shutdown(true);
}

/// `slatectl share <args>` against the engine on `root`, answering its questions with `typed`.
async fn lan_cli(root: &Path, args: &[&str], typed: &str) -> (i32, String) {
    let (root, args, typed) = (root.to_string_lossy().into_owned(), args.iter().map(|a| a.to_string()).collect::<Vec<_>>(), typed.to_string());
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        let code = cs_engine::lan_cli::run_lan(&root, &args, &mut std::io::Cursor::new(typed), &mut out);
        (code, String::from_utf8_lossy(&out).into_owned())
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn a_computer_nobody_sits_at_is_shared_and_paired_from_its_shell() {
    let dir = TempDir::new("lan-cli");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();

    let (code, said) = lan_cli(dir.path(), &["status"], "").await;
    assert_eq!(code, 0);
    assert!(said.contains("sharing: off") && said.contains("paired computers: none"), "{said}");
    // Pairing a computer that is not shared says what to do first.
    let (code, said) = lan_cli(dir.path(), &["pair"], "").await;
    assert_eq!(code, 1);
    assert!(said.contains("slatectl share on"), "{said}");

    // Shared on a loopback port for the test; `lan on` itself takes the configured address.
    let mut local = connect_loopback(&engine).await;
    let configured = local.ask(json!({"type": "lanConfigure", "enabled": false, "bindAddr": "127.0.0.1:0"})).await.unwrap();
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    let repos = dir.path().join("repos");
    let (code, said) = lan_cli(dir.path(), &["on", "--repos", &repos.to_string_lossy()], "").await;
    assert_eq!(code, 0, "{said}");
    assert!(said.contains("sharing: on") && said.contains(&*repos.to_string_lossy()), "{said}");
    let port = local.ask(json!({"type": "lanStatus"})).await.unwrap()["port"].as_u64().unwrap() as u16;

    // `lan pair` opens the window, shows each asking computer's digits, and takes the typed answer: no, then yes.
    let root = dir.path().to_path_buf();
    let pairing = tokio::spawn(async move { lan_cli(&root, &["pair"], "n\ny\n").await });
    let mut open = false;
    for _ in 0..100 {
        open = local.ask(json!({"type": "lanStatus"})).await.unwrap().get("pairingOpenUntil").is_some();
        if open {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(open, "`lan pair` never opened pairing");
    let mut stranger = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let (strange_digits, reveal) = begin_nearby(&mut stranger, &fp, "Stranger").await.unwrap();
    assert_eq!(stranger.ask(reveal).await.unwrap()["code"], "pairingInvalid", "the typed no refuses it");
    let mut mac = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let (digits, reveal) = begin_nearby(&mut mac, &fp, "Work MacBook").await.unwrap();
    let paired = mac.ask(reveal).await.unwrap();
    assert_eq!(paired["type"], "paired", "the typed yes pairs it");
    let (code, said) = pairing.await.unwrap();
    assert_eq!(code, 0, "{said}");
    let spaced = |d: &str| format!("{} {}", &d[..3], &d[3..]);
    assert!(said.contains(&spaced(&strange_digits)) && said.contains(&spaced(&digits)), "both numbers were shown: {said}");
    assert!(said.contains("commandslate://pair?code=cs-pair-v1:"), "{said}");
    assert!(said.contains("Paired with \"Work MacBook\"."), "{said}");

    // Nothing to read is a no: a pairing is never approved by a script with no one looking.
    let root = dir.path().to_path_buf();
    let unattended = tokio::spawn(async move { lan_cli(&root, &["pair"], "").await });
    let mut asked = None;
    for _ in 0..100 {
        if local.ask(json!({"type": "lanStatus"})).await.unwrap().get("pairingOpenUntil").is_some() {
            let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
            let (_, reveal) = begin_nearby(&mut lan, &fp, "Nobody Home").await.unwrap();
            asked = Some(lan.ask(reveal).await.unwrap());
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(asked.unwrap()["code"], "pairingInvalid");
    unattended.abort();

    // The paired computer is listed and can be revoked from the same shell.
    let device = paired["deviceId"].as_str().unwrap();
    let (_, said) = lan_cli(dir.path(), &["status"], "").await;
    assert!(said.contains(device) && said.contains("Work MacBook"), "{said}");
    let (code, said) = lan_cli(dir.path(), &["revoke", device], "").await;
    assert_eq!(code, 0, "{said}");
    assert!(said.contains("paired computers: none"), "{said}");
    let (code, said) = lan_cli(dir.path(), &["off"], "").await;
    assert_eq!(code, 0);
    assert!(said.contains("sharing: off"), "{said}");

    engine.shutdown(true);
}

#[tokio::test]
async fn a_shared_computer_does_not_idle_out_with_nobody_connected() {
    let dir = TempDir::new("lan-idle");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_millis(150),
    });
    engine.start().await.unwrap();
    {
        let mut local = connect_loopback(&engine).await;
        let on = local.ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0"})).await.unwrap();
        assert_eq!(on["listening"], true);
    }
    // Nothing held and nobody connected for several idle periods: its paired clients can still reach it.
    assert!(tokio::time::timeout(Duration::from_millis(700), engine.wait_done()).await.is_err(), "a shared engine idled out");
    {
        let mut local = connect_loopback(&engine).await;
        let off = local.ask(json!({"type": "lanConfigure", "enabled": false})).await.unwrap();
        assert_eq!(off["enabled"], false);
    }
    // No longer shared, it goes the way any idle engine does.
    assert!(tokio::time::timeout(Duration::from_secs(3), engine.wait_done()).await.is_ok(), "the engine never idled out once sharing was off");
}

/// A paired computer opens a terminal on the host in the host's own shell
/// (`spawn {hostShell}`), finds it in the host's list, and attaches to it by
/// its id under a key that names its own computer's folder, as the app does.
#[cfg(unix)]
#[tokio::test]
async fn a_paired_computer_opens_and_attaches_a_host_shell() {
    let dir = TempDir::new("lan-shell");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let configured = local
        .ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0", "reposRoot": dir.path().join("repos").to_string_lossy()}))
        .await
        .unwrap();
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    let minted = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
    let secret = decode_pairing_code(minted["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
    let device_token = {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let paired = lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Laptop", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        paired["deviceToken"].as_str().unwrap().to_string()
    };
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let welcome = lan.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": device_token})).await.unwrap();
    assert_eq!(welcome["type"], "welcome");

    let board = dir.path().join("workspaces").join("acme");
    fs::create_dir_all(&board).unwrap();
    // The host's own window follows threads, and so hears of the thread's terminal opened from the other computer.
    assert_eq!(local.ask(json!({"type": "watchThreads"})).await.unwrap()["type"], "ok");
    assert_eq!(lan.ask(json!({"type": "watchThreads"})).await.unwrap()["type"], "ok");
    // The line an old host would run ends at once; a host shell does not.
    let spawned = lan
        .ask(json!({
            "type": "spawn",
            "key": {"boardDir": board.to_string_lossy(), "paneId": "deck-term-t-remote-1"},
            "commandLine": "exit 7",
            "hostShell": true,
            "workingDirectory": dir.path().to_string_lossy(),
            "thread": "t-remote",
            "cols": 80,
            "rows": 24,
        }))
        .await
        .unwrap();
    assert_eq!(spawned["type"], "spawned", "{spawned}");
    let sid = spawned["sessionId"].as_str().unwrap().to_string();
    tokio::time::sleep(Duration::from_millis(500)).await;

    let _ = local.ask(json!({"type": "list"})).await.unwrap();
    let heard = local.notices.iter().find(|n| n["type"] == "terminalStarted").cloned().expect("the host's window is told");
    assert_eq!(heard["threadId"], "t-remote");
    assert_eq!(heard["sessionId"], sid.as_str());
    assert_eq!(heard["paneId"], "deck-term-t-remote-1");
    assert_eq!(heard["workspaceDir"], board.to_string_lossy().as_ref());
    assert!(!lan.notices.iter().any(|n| n["type"] == "terminalStarted"), "the computer that opened it already knows");

    let listed = lan.ask(json!({"type": "list"})).await.unwrap();
    let ours = listed["sessions"].as_array().unwrap().iter().find(|s| s["sessionId"] == sid.as_str()).cloned().expect("the host lists it");
    assert_eq!(ours["running"], true, "the host's shell ran, not the line: {ours}");
    assert_eq!(ours["key"]["boardDir"], board.to_string_lossy().as_ref());

    let attached = lan
        .ask(json!({"type": "attach", "key": {"boardDir": "/Users/me/Library/commandslate/workspaces/acme", "paneId": "deck-term-t-remote-1"}, "sessionId": sid}))
        .await
        .unwrap();
    assert_eq!(attached["type"], "attached", "{attached}");
    assert_eq!(attached["sessionId"], sid.as_str());
    let _ = lan.ask(json!({"type": "kill", "sessionId": sid})).await;
}

#[tokio::test]
async fn files_go_both_ways_with_a_paired_computer_and_stay_in_the_thread() {
    let dir = TempDir::new("lan-files");
    let data = dir.path().to_path_buf();
    let board = data.join("workspaces").join("acme");
    let repo = dir.path().join("src").join("app");
    fs::create_dir_all(&board).unwrap();
    fs::create_dir_all(&repo).unwrap();
    fs::write(dir.path().join("secret.txt"), "not yours").unwrap();
    let folders = json!([repo.to_string_lossy()]);
    cs_engine::db::write(&data, |tx| {
        let entries = vec![json!({"name": "acme", "boardDirName": "acme", "folders": folders})];
        let folder = |e: &serde_json::Map<String, Value>| e.get("boardDirName").and_then(Value::as_str).map(str::to_string);
        cs_engine::db::put_workspaces(tx, &entries, folder).map_err(|e| e.to_string())
    })
    .unwrap();
    let (db_root, key) = cs_engine::db::place_of(&board);
    let record = json!({"id": "t-files", "title": "Files", "dir": "t-files", "origin": "created", "mode": "chat", "folders": folders});
    cs_engine::db::write(&db_root, |tx| cs_engine::db::put_threads(tx, &key, &[record]).map_err(|e| e.to_string())).unwrap();

    let engine =
        Engine::new(Config { data_root: data.to_string_lossy().into_owned(), version: "0.4.8-test".into(), idle_shutdown: Duration::from_secs(60) });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let configured = local
        .ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0", "reposRoot": dir.path().join("repos").to_string_lossy()}))
        .await
        .unwrap();
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    let minted = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
    let secret = decode_pairing_code(minted["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
    let device_token = {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let paired = lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Laptop", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        paired["deviceToken"].as_str().unwrap().to_string()
    };
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let welcome = lan.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": device_token})).await.unwrap();
    assert!(welcome["capabilities"].as_array().unwrap().contains(&json!("files1")));
    let b64 = |s: &[u8]| base64::engine::general_purpose::STANDARD.encode(s);
    let ws = board.to_string_lossy().into_owned();

    // An attachment from the other computer lands in dropped/, in two pieces, under a name of its own.
    let first = lan.ask(json!({"type": "putFile", "workspaceDir": ws, "name": "../shot.png", "offset": 0, "data": b64(b"abc")})).await.unwrap();
    assert_eq!(first["type"], "filePut", "{first}");
    assert_eq!(first["name"], "shot.png");
    let rest = lan.ask(json!({"type": "putFile", "workspaceDir": ws, "name": "shot.png", "offset": 3, "data": b64(b"def")})).await.unwrap();
    assert_eq!(rest["size"], 6, "{rest}");
    let host_path = PathBuf::from(first["path"].as_str().unwrap());
    assert_eq!(host_path, board.join("dropped").join("shot.png"));
    assert_eq!(fs::read(&host_path).unwrap(), b"abcdef");
    // And the chat's own read of a dropped file serves it back.
    let shown = lan.ask(json!({"type": "readShownFile", "path": host_path.to_string_lossy()})).await.unwrap();
    assert_eq!(shown["base64"], b64(b"abcdef"));

    // A file dropped into the thread's checkout, and read back out of it.
    let into = |path: &str, replace: bool, data: &[u8]| json!({"type": "putFile", "workspaceDir": ws, "threadId": "t-files", "repo": "app", "path": path, "replace": replace, "offset": 0, "data": b64(data)});
    assert_eq!(lan.ask(into("docs/notes.md", false, b"# hi")).await.unwrap()["type"], "filePut");
    assert_eq!(fs::read_to_string(repo.join("docs/notes.md")).unwrap(), "# hi");
    let again = lan.ask(into("docs/notes.md", false, b"x")).await.unwrap();
    assert_eq!(again["type"], "error", "not over a file without replace: {again}");
    assert_eq!(lan.ask(into("docs/notes.md", true, b"# hello")).await.unwrap()["size"], 7);
    let got = lan.ask(json!({"type": "getFile", "workspaceDir": ws, "threadId": "t-files", "repo": "app", "path": "docs/notes.md"})).await.unwrap();
    assert_eq!(got["type"], "fileData", "{got}");
    assert_eq!((got["size"].as_u64(), got["data"].as_str()), (Some(7), Some(b64(b"# hello").as_str())));

    // Nothing reaches past the checkout.
    for path in ["../secret.txt", "../../secret.txt", "/etc/hosts", ".git/config"] {
        let put = lan.ask(into(path, true, b"x")).await.unwrap();
        assert_eq!(put["type"], "error", "{path}: {put}");
        let read = lan.ask(json!({"type": "getFile", "workspaceDir": ws, "threadId": "t-files", "repo": "app", "path": path})).await.unwrap();
        assert_eq!(read["type"], "error", "{path}: {read}");
    }
    assert_eq!(fs::read_to_string(dir.path().join("secret.txt")).unwrap(), "not yours");
    let other = lan.ask(json!({"type": "getFile", "workspaceDir": ws, "threadId": "t-nope", "repo": "app", "path": "docs/notes.md"})).await.unwrap();
    assert_eq!(other["type"], "error", "{other}");
}

#[tokio::test]
async fn a_paired_computer_reaches_a_dev_server_here_through_a_tunnel() {
    let dir = TempDir::new("lan-tunnel");
    let engine = Engine::new(Config {
        data_root: dir.path().to_string_lossy().into_owned(),
        version: "0.4.8-test".into(),
        idle_shutdown: Duration::from_secs(60),
    });
    engine.start().await.unwrap();
    let mut local = connect_loopback(&engine).await;
    let configured = local
        .ask(json!({"type": "lanConfigure", "enabled": true, "bindAddr": "127.0.0.1:0", "reposRoot": dir.path().join("repos").to_string_lossy()}))
        .await
        .unwrap();
    let port = configured["port"].as_u64().unwrap() as u16;
    let fp = configured["fingerprint"].as_str().unwrap().to_string();
    let minted = local.ask(json!({"type": "lanCreatePairingCode", "host": "127.0.0.1", "ttlSeconds": 60})).await.unwrap();
    let secret = decode_pairing_code(minted["code"].as_str().unwrap())["secret"].as_str().unwrap().to_string();
    let device_token = {
        let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
        let paired = lan.ask(json!({"type": "pair", "secret": secret, "deviceName": "Laptop", "protocolVersion": PROTOCOL_VERSION})).await.unwrap();
        paired["deviceToken"].as_str().unwrap().to_string()
    };
    let mut lan = connect_lan_tls("127.0.0.1", port, &fp).await.unwrap();
    let welcome = lan.ask(json!({"type": "hello", "protocolVersion": PROTOCOL_VERSION, "deviceToken": device_token})).await.unwrap();
    assert!(welcome["capabilities"].as_array().unwrap().contains(&json!("tun1")));

    // A dev server on this computer: answers each line in capitals, and hangs up on "bye".
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dev_port = server.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = server.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = sock.read(&mut buf).await {
                    if n == 0 || buf[..n].starts_with(b"bye") {
                        break;
                    }
                    let _ = sock.write_all(&buf[..n].to_ascii_uppercase()).await;
                }
            });
        }
    });

    let opened = lan.ask(json!({"type": "openTunnel", "port": dev_port})).await.unwrap();
    assert_eq!(opened["type"], "tunnelOpened", "{opened}");
    assert_eq!(opened["port"], dev_port);
    let tid = opened["tunnelId"].as_str().unwrap().to_string();
    lan.input(&tid, b"get /\n").await;
    let out = lan.read_until(&tid, |out, _| out.ends_with(b"\n")).await;
    assert_eq!(out, b"GET /\n");

    // Another connection cannot write into it.
    local.input(&tid, b"sneaky\n").await;
    lan.input(&tid, b"again\n").await;
    let out = lan.read_until(&tid, |out, _| out.ends_with(b"\n")).await;
    assert_eq!(out, b"AGAIN\n");

    // The server hangs up: the computer is told.
    lan.input(&tid, b"bye\n").await;
    lan.read_until(&tid, |_, notices| notices.iter().any(|n| n["type"] == "tunnelClosed" && n["tunnelId"] == tid.as_str())).await;

    // A second tunnel closes when asked; a port nothing answers on is refused.
    let second = lan.ask(json!({"type": "openTunnel", "port": dev_port})).await.unwrap();
    let second_id = second["tunnelId"].as_str().unwrap().to_string();
    assert_ne!(second_id, tid);
    assert_eq!(lan.ask(json!({"type": "closeTunnel", "tunnelId": second_id})).await.unwrap()["type"], "ok");
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let refused = lan.ask(json!({"type": "openTunnel", "port": free})).await.unwrap();
    assert_eq!(refused["type"], "error", "{refused}");
    let bad = lan.ask(json!({"type": "openTunnel", "port": 0})).await.unwrap();
    assert_eq!(bad["type"], "error", "{bad}");
}
