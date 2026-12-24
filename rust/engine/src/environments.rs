//! LAN environments (env1): self-signed TLS identity, opt-in LAN listener
//! config, single-use 5-minute pairing codes, per-device token store with
//! revoke, and git remote URL normalization.
//!
//! Loopback connections and LAN connections are strictly separated:
//! - Loopback uses plaintext TCP on 127.0.0.1 with the 0600 `daemon.endpoint` token.
//! - LAN uses TLS (aws-lc-rs, post-quantum key exchange) with a self-signed cert
//!   whose SHA-256 fingerprint is pinned by paired clients, and per-device tokens
//!   stored only as SHA-256 hashes on the host.

use std::fs;
use std::io::Write;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::endpoint;
use crate::protocol::{dart_json, iso8601_now};
use crate::questions::now_ms;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_PAIRING_EXPIRED, ERROR_PAIRING_INVALID};

/// Default TCP port for the opt-in LAN listener.
pub const DEFAULT_LAN_PORT: u16 = 47221;
/// Default pairing code lifetime: 5 minutes.
pub const DEFAULT_PAIRING_TTL_SECS: u64 = 300;
/// Pairing code string prefix.
pub const PAIRING_CODE_PREFIX: &str = "cs-pair-v1:";

fn env_dir(data_root: &Path) -> PathBuf {
    data_root.join("environments")
}

fn host_config_path(data_root: &Path) -> PathBuf {
    env_dir(data_root).join("host.json")
}

fn tls_cert_path(data_root: &Path) -> PathBuf {
    env_dir(data_root).join("tls-cert.der")
}

fn tls_key_path(data_root: &Path) -> PathBuf {
    env_dir(data_root).join("tls-key.der")
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    let _ = fs::remove_file(&tmp);
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(&tmp)?.write_all(bytes)?;
    fs::rename(&tmp, path)
}

/// SHA-256 hex digest (64 lowercase hex characters).
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Default root directory where mirrored repos are cloned on this host:
/// `~/Developer/CommandSlate`, beside the workspaces, out of the folders
/// iCloud and OneDrive sync. Clones already under the older
/// `~/CommandSlate/repos` keep it, so nothing is cloned twice. A host that
/// saved its settings keeps the root it saved.
pub fn default_repos_root() -> String {
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_else(|_| ".".into());
    repos_root_under(Path::new(&home)).to_string_lossy().into_owned()
}

fn repos_root_under(home: &Path) -> PathBuf {
    let legacy = home.join("CommandSlate").join("repos");
    let recommended = home.join("Developer").join("CommandSlate");
    if !recommended.is_dir() && legacy.is_dir() {
        legacy
    } else {
        recommended
    }
}

/// Human-friendly name for this computer.
pub fn host_name() -> String {
    for key in ["COMMANDSLATE_HOST_NAME", "HOSTNAME", "COMPUTERNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    #[cfg(unix)]
    {
        if let Ok(out) = std::process::Command::new("hostname").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s.strip_suffix(".local").unwrap_or(&s).to_string();
                }
            }
        }
    }
    "This computer".to_string()
}

/// Best-effort non-loopback LAN IPv4 addresses for this host.
pub fn local_lan_addresses() -> Vec<String> {
    let mut addrs = Vec::new();
    // Connect a UDP socket to a public IP (no packets sent) to learn the
    // default outbound interface address cross-platform.
    for probe in ["192.0.2.1:80", "10.255.255.1:80", "172.16.0.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(local) = sock.local_addr() {
                    if let IpAddr::V4(ip) = local.ip() {
                        if !ip.is_loopback() && !ip.is_unspecified() {
                            let s = ip.to_string();
                            if !addrs.contains(&s) {
                                addrs.push(s);
                            }
                        }
                    }
                }
            }
        }
    }
    if addrs.is_empty() {
        addrs.push("127.0.0.1".to_string());
    }
    addrs
}

/// Loaded or freshly generated self-signed TLS identity for the LAN listener.
#[derive(Clone)]
pub struct TlsIdentity {
    pub acceptor: tokio_rustls::TlsAcceptor,
    pub fingerprint: String,
    pub cert_der: Vec<u8>,
}

/// Loads the host's self-signed TLS cert/key from `<data_root>/environments/`
/// or generates a new pair on first use.
pub fn load_or_create_tls(data_root: &Path) -> anyhow::Result<TlsIdentity> {
    let cert_path = tls_cert_path(data_root);
    let key_path = tls_key_path(data_root);

    let (cert_der, key_der) = if cert_path.is_file() && key_path.is_file() {
        (fs::read(&cert_path)?, fs::read(&key_path)?)
    } else {
        let mut sans = vec!["commandslate.local".to_string(), "localhost".to_string(), "127.0.0.1".to_string()];
        for ip in local_lan_addresses() {
            if !sans.contains(&ip) {
                sans.push(ip);
            }
        }
        let certified = rcgen::generate_simple_self_signed(sans)?;
        let cert_der = certified.cert.der().to_vec();
        let key_der = certified.signing_key.serialize_der();
        write_private_file(&cert_path, &cert_der)?;
        write_private_file(&key_path, &key_der)?;
        (cert_der, key_der)
    };

    let fingerprint = sha256_hex(&cert_der);
    let provider = crate::tls::provider();
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(cert_der.clone())], PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_der)))?;

    Ok(TlsIdentity { acceptor: tokio_rustls::TlsAcceptor::from(Arc::new(config)), fingerprint, cert_der })
}

/// A paired client device stored on the host. Only the SHA-256 hash of its
/// per-device token is kept on disk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredDevice {
    pub id: String,
    pub name: String,
    pub token_hash: String,
    pub paired_at: String,
    pub last_seen_at: Option<String>,
    /// When `last_seen_at` was last written to disk (ms), in memory only: a
    /// sign-in rewrites `host.json` at most once per [LAST_SEEN_SAVE_EVERY_MS].
    /// None until this run has written it.
    pub last_seen_saved_ms: Option<i64>,
}

/// How often a device's sign-ins write its last-seen time to disk. Between
/// writes it is kept in memory (and shown from there); a crash loses at most
/// this much of it.
pub const LAST_SEEN_SAVE_EVERY_MS: i64 = 60 * 60 * 1000;

impl StoredDevice {
    pub fn to_wire_json(&self) -> Value {
        let mut obj = json!({
            "id": self.id,
            "name": self.name,
            "pairedAt": self.paired_at,
        });
        if let Some(seen) = &self.last_seen_at {
            obj["lastSeenAt"] = json!(seen);
        }
        obj
    }

    fn to_disk_json(&self) -> Value {
        let mut obj = self.to_wire_json();
        obj["tokenHash"] = json!(self.token_hash);
        obj
    }

    fn from_disk_json(v: &Value) -> Option<Self> {
        Some(Self {
            id: v.get("id")?.as_str()?.to_string(),
            name: v.get("name")?.as_str()?.to_string(),
            token_hash: v.get("tokenHash")?.as_str()?.to_string(),
            paired_at: v.get("pairedAt")?.as_str()?.to_string(),
            last_seen_at: v.get("lastSeenAt").and_then(Value::as_str).map(String::from),
            last_seen_saved_ms: None,
        })
    }
}

/// Persistent host LAN sharing configuration.
#[derive(Clone, Debug)]
pub struct HostConfig {
    /// Off by default; never starts listening unless explicitly enabled.
    pub enabled: bool,
    pub bind_addr: String,
    pub repos_root: String,
    pub devices: Vec<StoredDevice>,
    /// A sign-in moved a last-seen time that is not on disk yet; in memory
    /// only. The engine writes it as it stops (`save_unsaved`).
    pub last_seen_unsaved: bool,
}

impl Default for HostConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            bind_addr: format!("0.0.0.0:{DEFAULT_LAN_PORT}"),
            repos_root: default_repos_root(),
            devices: Vec::new(),
            last_seen_unsaved: false,
        }
    }
}

impl HostConfig {
    pub fn load(data_root: &Path) -> Self {
        let path = host_config_path(data_root);
        let Ok(raw) = fs::read_to_string(&path) else {
            return Self::default();
        };
        let Ok(v) = serde_json::from_str::<Value>(&raw) else {
            return Self::default();
        };
        let defaults = Self::default();
        let enabled = v.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let bind_addr = v.get("bindAddr").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(String::from).unwrap_or(defaults.bind_addr);
        let repos_root = v.get("reposRoot").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(String::from).unwrap_or(defaults.repos_root);
        let devices =
            v.get("devices").and_then(Value::as_array).map(|arr| arr.iter().filter_map(StoredDevice::from_disk_json).collect()).unwrap_or_default();
        Self { enabled, bind_addr, repos_root, devices, last_seen_unsaved: false }
    }

    /// Writes the last-seen times sign-ins have held in memory, if any.
    pub fn save_unsaved(&mut self, data_root: &Path) -> std::io::Result<()> {
        if self.last_seen_unsaved {
            self.save(data_root)?;
        }
        Ok(())
    }

    /// Writes `host.json`. Every device's last-seen time is on disk once it
    /// has, so each is marked written.
    pub fn save(&mut self, data_root: &Path) -> std::io::Result<()> {
        let body = json!({
            "enabled": self.enabled,
            "bindAddr": self.bind_addr,
            "reposRoot": self.repos_root,
            "devices": self.devices.iter().map(StoredDevice::to_disk_json).collect::<Vec<_>>(),
        });
        write_private_file(&host_config_path(data_root), dart_json(&body).as_bytes())?;
        let written = now_ms();
        for dev in &mut self.devices {
            dev.last_seen_saved_ms = Some(written);
        }
        self.last_seen_unsaved = false;
        Ok(())
    }

    /// Mints a new per-device token, records only its SHA-256 hash, and
    /// returns `(device, raw_device_token)`.
    pub fn add_device(&mut self, name: &str) -> (StoredDevice, String) {
        let id_bytes: [u8; 8] = rand::random();
        let id = format!("dev-{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(id_bytes));
        let token = format!("csd_{}", endpoint::new_token());
        let token_hash = sha256_hex(token.as_bytes());
        let now = iso8601_now();
        let clean_name = {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                "Remote client".to_string()
            } else {
                trimmed.chars().take(80).collect()
            }
        };
        let device = StoredDevice { id, name: clean_name, token_hash, paired_at: now.clone(), last_seen_at: Some(now), last_seen_saved_ms: None };
        self.devices.push(device.clone());
        (device, token)
    }

    /// Constant-time lookup of a per-device token at [current_ms]: the
    /// device's id when it is valid, with its last-seen time set, and whether
    /// that is due to be written (`save`): not since this run started, or
    /// not for [LAST_SEEN_SAVE_EVERY_MS]. A sign-in does not rewrite
    /// `host.json` each time.
    pub fn verify_device_token(&mut self, token: &str, current_ms: i64) -> Option<(String, bool)> {
        if token.is_empty() {
            return None;
        }
        let offered_hash = sha256_hex(token.as_bytes());
        let dev = self.devices.iter_mut().find(|dev| endpoint::secrets_match(&dev.token_hash, &offered_hash))?;
        dev.last_seen_at = Some(iso8601_now());
        // A clock set back since the last write counts as due too, so it is never held off for hours.
        let due = dev.last_seen_saved_ms.is_none_or(|saved| !(0..LAST_SEEN_SAVE_EVERY_MS).contains(&current_ms.saturating_sub(saved)));
        let id = dev.id.clone();
        self.last_seen_unsaved = true;
        Some((id, due))
    }

    pub fn revoke_device(&mut self, device_id: &str) -> bool {
        let before = self.devices.len();
        self.devices.retain(|d| d.id != device_id);
        self.devices.len() != before
    }
}

/// Active single-use pairing code held in memory on the host.
#[derive(Clone, Debug)]
pub struct PendingPairing {
    pub secret: String,
    pub expires_at_ms: i64,
}

impl PendingPairing {
    pub fn new(ttl_secs: u64) -> Self {
        let ttl = ttl_secs.clamp(1, DEFAULT_PAIRING_TTL_SECS) as i64;
        Self { secret: endpoint::new_token(), expires_at_ms: now_ms().saturating_add(ttl.saturating_mul(1000)) }
    }

    pub fn encode_code(&self, host: &str, port: u16, fingerprint: &str, host_name: &str) -> String {
        let payload = json!({
            "host": host,
            "port": port,
            "fingerprint": fingerprint,
            "secret": self.secret,
            "hostName": host_name,
            "expiresAt": self.expires_at_ms,
        });
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(dart_json(&payload));
        format!("{PAIRING_CODE_PREFIX}{encoded}")
    }
}

/// Redeems a single-use pairing secret. Always consumes the pending code on
/// success or expiry so it can never be reused.
pub fn redeem_pairing(pending: &mut Option<PendingPairing>, offered_secret: &str, current_ms: i64) -> Result<(), (&'static str, String)> {
    let Some(code) = pending.as_ref() else {
        return Err((ERROR_PAIRING_INVALID, "no active pairing code".into()));
    };
    if current_ms > code.expires_at_ms {
        *pending = None;
        return Err((ERROR_PAIRING_EXPIRED, "pairing code has expired".into()));
    }
    if !endpoint::secrets_match(&code.secret, offered_secret) {
        return Err((ERROR_PAIRING_INVALID, "invalid pairing code".into()));
    }
    // Single-use: consume immediately.
    *pending = None;
    Ok(())
}

/// How long a nearby computer's request waits on the operator's answer.
pub const NEARBY_PAIRING_TTL_MS: i64 = 120_000;
/// How many nearby pairings one pairing window begins before it closes. Each
/// is a one-in-a-million draw for someone steering the digits, so this bounds
/// their chance at a few in a million.
pub const NEARBY_MAX_TRIES: u32 = 5;
/// The length of the number each side chooses for a nearby pairing.
pub const NEARBY_NONCE_BYTES: usize = 32;
/// What a discovery probe starts with. The rest of it is padding, up to
/// [DISCOVERY_PROBE_BYTES]: an answer is never larger than the probe it
/// answers, so a probe sent with someone else's address gets them no more
/// traffic than the sender spent. (`cs-discover-v1`, a bare 14 bytes, is no
/// longer answered: its answer was over ten times its size.)
pub const DISCOVERY_PROBE: &[u8] = b"cs-discover-v2";
/// The size of a discovery probe, padding included.
pub const DISCOVERY_PROBE_BYTES: usize = 512;
/// The most characters of the host's name an answer carries (as the client shows it).
pub const DISCOVERY_NAME_CHARS: usize = 80;
/// The most discovery answers a host sends in one second, to everyone together.
pub const DISCOVERY_ANSWERS_PER_SEC: u32 = 20;

/// A discovery probe: [DISCOVERY_PROBE], zero-padded to [DISCOVERY_PROBE_BYTES].
pub fn discovery_probe() -> Vec<u8> {
    let mut probe = DISCOVERY_PROBE.to_vec();
    probe.resize(DISCOVERY_PROBE_BYTES, 0);
    probe
}

/// Whether [datagram] is a whole discovery probe: the tag, then zeros, at full size.
pub fn is_discovery_probe(datagram: &[u8]) -> bool {
    datagram.len() == DISCOVERY_PROBE_BYTES && datagram.starts_with(DISCOVERY_PROBE) && datagram[DISCOVERY_PROBE.len()..].iter().all(|b| *b == 0)
}

/// The answer to a discovery probe of [probe_len] bytes, never larger than
/// it: a name too long to fit is cut until it does. None only when even a
/// nameless answer would not fit.
pub fn discovery_answer(host_name: &str, port: u16, fingerprint: &str, pairing: bool, probe_len: usize) -> Option<Vec<u8>> {
    let mut name: String = host_name.chars().take(DISCOVERY_NAME_CHARS).collect();
    loop {
        let answer =
            json!({"cs": "here-v1", "hostName": name, "port": port, "fingerprint": fingerprint, "pairing": pairing}).to_string().into_bytes();
        if answer.len() <= probe_len {
            return Some(answer);
        }
        name.pop()?;
    }
}

/// Lowercase hex of `bytes`.
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(&mut out, "{b:02x}");
        out
    })
}

/// The bytes `text` spells in hex, or None when it is not hex.
pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok()).collect()
}

/// The six digits both computers show for a nearby pairing, from the
/// certificate the TLS session was made with and the number each side chose.
///
/// The client commits to its number before the host shows its own, and shows
/// it only after: someone in the middle has to hand each side a certificate
/// and a number before knowing what the other will hash them with, so the two
/// screens agree by luck alone, one time in a million. The operator comparing
/// them is the check. Both numbers are `NEARBY_NONCE_BYTES` long, so nothing
/// here can be moved from one field to the next.
pub fn pairing_sas(fingerprint: &str, host_nonce: &[u8], client_nonce: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"cs-pair-sas-v1\n");
    hash.update(fingerprint.to_ascii_lowercase().as_bytes());
    hash.update(b"\n");
    hash.update(host_nonce);
    hash.update(client_nonce);
    let digest = hash.finalize();
    let number = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 1_000_000;
    format!("{number:06}")
}

/// A nearby computer part way through pairing with no code carried over.
#[derive(Clone, Debug)]
pub struct NearbyPairing {
    pub request_id: String,
    /// The LAN connection that asked, which is answered when the operator decides.
    pub cid: u64,
    /// SHA-256 (hex) of the client's number, taken before the host showed its own.
    pub commit: String,
    pub host_nonce: Vec<u8>,
    pub device_name: String,
    pub expires_at_ms: i64,
    /// Set once the client showed its number: the digits, and the request the answer goes to.
    pub shown: Option<(String, Option<Value>)>,
}

impl NearbyPairing {
    pub fn new(cid: u64, commit: &str, device_name: &str, current_ms: i64) -> Self {
        let id_bytes: [u8; 8] = rand::random();
        let host_nonce: [u8; NEARBY_NONCE_BYTES] = rand::random();
        Self {
            request_id: format!("pr-{}", hex(&id_bytes)),
            cid,
            commit: commit.to_ascii_lowercase(),
            host_nonce: host_nonce.to_vec(),
            device_name: device_name.trim().chars().take(80).collect(),
            expires_at_ms: current_ms.saturating_add(NEARBY_PAIRING_TTL_MS),
            shown: None,
        }
    }

    /// Takes the number the client now shows (hex): the digits when it is the
    /// one committed to, else None, which ends the pairing.
    pub fn reveal(&self, fingerprint: &str, nonce_hex: &str) -> Option<String> {
        let nonce = unhex(nonce_hex).filter(|n| n.len() == NEARBY_NONCE_BYTES)?;
        endpoint::secrets_match(&sha256_hex(&nonce), &self.commit).then(|| pairing_sas(fingerprint, &self.host_nonce, &nonce))
    }

    /// As `lanStatus` shows it to the operator, once there are digits to compare.
    pub fn to_wire_json(&self) -> Option<Value> {
        let (code, _) = self.shown.as_ref()?;
        Some(json!({"requestId": self.request_id, "deviceName": self.device_name, "code": code, "expiresAt": self.expires_at_ms}))
    }
}

/// Whether a discovery probe from `peer` is answered: only a private,
/// link-local or loopback address, so the reply never leaves the local network.
pub fn answers_discovery(peer: IpAddr) -> bool {
    match peer {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// Normalizes a git remote URL so HTTPS, SSH, SCP-style, and `.git`-suffixed
/// URLs for the same repository compare equal across machines.
///
/// Examples:
/// - `https://github.com/Acme/Web.git` -> `github.com/acme/web`
/// - `git@github.com:Acme/Web`         -> `github.com/acme/web`
/// - `ssh://git@gitlab.com:22/a/b.git` -> `gitlab.com/a/b`
/// - `file:///tmp/repo.git`            -> `file:///tmp/repo`
pub fn normalize_remote_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if let Some(rest) = trimmed.strip_prefix("file://") {
        let clean = rest.trim_end_matches('/').strip_suffix(".git").unwrap_or(rest.trim_end_matches('/'));
        return format!("file://{clean}");
    }
    if let Some((_scheme, rest)) = trimmed.split_once("://") {
        // Strip optional `user@`
        let without_user = match rest.split_once('@') {
            Some((_, after)) if !rest.split('/').next().unwrap_or_default().is_empty() && rest.find('@') < rest.find('/') => after,
            _ => rest,
        };
        let (host_port, path) = without_user.split_once('/').unwrap_or((without_user, ""));
        // Strip standard port if present
        let host = host_port.split(':').next().unwrap_or(host_port).to_ascii_lowercase();
        let path = path.trim_matches('/').strip_suffix(".git").unwrap_or(path.trim_matches('/')).to_ascii_lowercase();
        return if path.is_empty() { host } else { format!("{host}/{path}") };
    }
    // SCP-style: user@host:owner/repo.git
    if let Some((left, path)) = trimmed.split_once(':') {
        if !left.contains('/') && !left.contains('\\') {
            let host = left.split_once('@').map_or(left, |(_, h)| h).to_ascii_lowercase();
            let path = path.trim_matches('/').strip_suffix(".git").unwrap_or(path.trim_matches('/')).to_ascii_lowercase();
            return format!("{host}/{path}");
        }
    }
    // Bare local path (used in tests)
    let clean = trimmed.replace('\\', "/");
    clean.trim_end_matches('/').strip_suffix(".git").unwrap_or(clean.trim_end_matches('/')).to_string()
}

/// Validates a bind address string (`host:port`).
pub fn validate_bind_addr(addr: &str) -> Result<std::net::SocketAddr, (&'static str, String)> {
    addr.trim().parse::<std::net::SocketAddr>().map_err(|e| (ERROR_BAD_REQUEST, format!("invalid bind address {addr:?}: {e}")))
}

/// Client-side TLS cert verifier that pins the server's exact SHA-256
/// certificate fingerprint. Refuses any changed or mismatched certificate.
#[derive(Debug)]
pub struct PinnedCertVerifier {
    expected_fingerprint: String,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl PinnedCertVerifier {
    pub fn new(expected_fingerprint: impl Into<String>) -> Self {
        Self { expected_fingerprint: expected_fingerprint.into().to_ascii_lowercase(), provider: crate::tls::provider() }
    }

    pub fn client_config(expected_fingerprint: impl Into<String>) -> rustls::ClientConfig {
        let verifier = Arc::new(Self::new(expected_fingerprint));
        rustls::ClientConfig::builder_with_provider(crate::tls::provider())
            .with_safe_default_protocol_versions()
            .expect("safe default TLS versions")
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth()
    }
}

impl rustls::client::danger::ServerCertVerifier for PinnedCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let actual = sha256_hex(end_entity.as_ref());
        if endpoint::secrets_match(&actual, &self.expected_fingerprint) {
            Ok(rustls::client::danger::ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(format!("pinned TLS certificate fingerprint mismatch: expected {}, got {actual}", self.expected_fingerprint)))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirrored_clones_under_the_old_root_keep_it() {
        let home = std::env::temp_dir().join(format!("cs-repos-root-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(&home).unwrap();
        assert_eq!(repos_root_under(&home), home.join("Developer").join("CommandSlate"));
        fs::create_dir_all(home.join("CommandSlate").join("repos")).unwrap();
        assert_eq!(repos_root_under(&home), home.join("CommandSlate").join("repos"));
        fs::create_dir_all(home.join("Developer").join("CommandSlate")).unwrap();
        assert_eq!(repos_root_under(&home), home.join("Developer").join("CommandSlate"));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn remote_url_normalization_matches_https_and_ssh() {
        assert_eq!(normalize_remote_url("https://github.com/Acme/Web.git"), "github.com/acme/web");
        assert_eq!(normalize_remote_url("git@github.com:Acme/Web.git"), "github.com/acme/web");
        assert_eq!(normalize_remote_url("ssh://git@github.com:22/Acme/Web/"), "github.com/acme/web");
        assert_eq!(normalize_remote_url("https://gitlab.com/org/sub/repo"), "gitlab.com/org/sub/repo");
    }

    #[test]
    fn pairing_code_is_single_use_and_expires() {
        let code = PendingPairing { secret: "sec-123".into(), expires_at_ms: 1_000 };
        let mut slot = Some(code.clone());
        // Wrong secret does not consume the code.
        assert_eq!(redeem_pairing(&mut slot, "wrong", 500).unwrap_err().0, ERROR_PAIRING_INVALID);
        assert!(slot.is_some());
        // Correct secret succeeds and consumes it.
        assert!(redeem_pairing(&mut slot, "sec-123", 500).is_ok());
        assert!(slot.is_none());
        // Second use fails.
        assert_eq!(redeem_pairing(&mut slot, "sec-123", 501).unwrap_err().0, ERROR_PAIRING_INVALID);

        // Expired code fails and clears slot.
        let mut expired_slot = Some(code);
        assert_eq!(redeem_pairing(&mut expired_slot, "sec-123", 1_001).unwrap_err().0, ERROR_PAIRING_EXPIRED);
        assert!(expired_slot.is_none());
    }

    #[test]
    fn nearby_pairing_digits_agree_only_for_the_same_certificate_and_numbers() {
        let (host, client) = ([7u8; NEARBY_NONCE_BYTES], [9u8; NEARBY_NONCE_BYTES]);
        let digits = pairing_sas("AB12", &host, &client);
        // The client derives the same (`nearbyPairing.test.ts` holds this vector too).
        assert_eq!(digits, "867816");
        // The fingerprint's case is not part of it; everything else is.
        assert_eq!(pairing_sas("ab12", &host, &client), digits);
        assert_ne!(pairing_sas("ab13", &host, &client), digits);
        assert_ne!(pairing_sas("ab12", &client, &host), digits);
        assert_ne!(pairing_sas("ab12", &host, &[8u8; NEARBY_NONCE_BYTES]), digits);
    }

    #[test]
    fn nearby_pairing_takes_only_the_number_committed_to() {
        let nonce = [3u8; NEARBY_NONCE_BYTES];
        let asked = NearbyPairing::new(4, &sha256_hex(&nonce).to_ascii_uppercase(), "  Work MacBook  ", 1_000);
        assert_eq!(asked.device_name, "Work MacBook");
        assert_eq!(asked.expires_at_ms, 1_000 + NEARBY_PAIRING_TTL_MS);
        assert_eq!(asked.host_nonce.len(), NEARBY_NONCE_BYTES);
        // Nothing to show the operator until the client has shown its number.
        assert!(asked.to_wire_json().is_none());
        assert_eq!(asked.reveal("fp", &hex(&nonce)), Some(pairing_sas("fp", &asked.host_nonce, &nonce)));
        assert_eq!(asked.reveal("fp", &hex(&[4u8; NEARBY_NONCE_BYTES])), None);
        assert_eq!(asked.reveal("fp", &hex(&nonce[..16])), None);
        assert_eq!(asked.reveal("fp", "not hex"), None);
        // Two requests never share the host's number.
        assert_ne!(NearbyPairing::new(4, "c", "a", 0).host_nonce, NearbyPairing::new(4, "c", "a", 0).host_nonce);
    }

    #[test]
    fn hex_goes_there_and_back() {
        assert_eq!(hex(&[0, 15, 255]), "000fff");
        assert_eq!(unhex("000fFF"), Some(vec![0, 15, 255]));
        assert_eq!(unhex("0"), None);
        assert_eq!(unhex("zz"), None);
        assert_eq!(unhex("é0"), None);
    }

    #[test]
    fn discovery_answers_only_the_local_network() {
        for local in ["192.168.1.20", "10.0.0.4", "172.16.3.3", "127.0.0.1", "169.254.1.1", "fe80::1", "fd00::1", "::1"] {
            assert!(answers_discovery(local.parse().unwrap()), "{local}");
        }
        for outside in ["8.8.8.8", "172.32.0.1", "2001:db8::1"] {
            assert!(!answers_discovery(outside.parse().unwrap()), "{outside}");
        }
    }

    #[test]
    fn a_discovery_answer_is_never_larger_than_its_probe() {
        let probe = discovery_probe();
        assert_eq!(probe.len(), DISCOVERY_PROBE_BYTES);
        assert!(is_discovery_probe(&probe));
        assert!(!is_discovery_probe(b"cs-discover-v1"));
        assert!(!is_discovery_probe(&probe[..probe.len() - 1]));
        let mut padded_with_junk = probe.clone();
        padded_with_junk[DISCOVERY_PROBE_BYTES - 1] = 1;
        assert!(!is_discovery_probe(&padded_with_junk));

        let fp = "a".repeat(64);
        let plain = discovery_answer("studio", 47221, &fp, true, DISCOVERY_PROBE_BYTES).unwrap();
        let said: Value = serde_json::from_slice(&plain).unwrap();
        assert_eq!(said, json!({"cs": "here-v1", "hostName": "studio", "port": 47221, "fingerprint": fp, "pairing": true}));
        // The worst a name can be: the longest shown, every character escaped to six bytes.
        let awful = "\u{1}".repeat(500);
        let cut = discovery_answer(&awful, 47221, &fp, true, DISCOVERY_PROBE_BYTES).unwrap();
        assert!(cut.len() <= DISCOVERY_PROBE_BYTES);
        let said: Value = serde_json::from_slice(&cut).unwrap();
        assert!(said["hostName"].as_str().unwrap().chars().count() < DISCOVERY_NAME_CHARS);
        // Shown at most the client's 80 characters, however long it is.
        let long = discovery_answer(&"x".repeat(500), 1, &fp, false, DISCOVERY_PROBE_BYTES).unwrap();
        let said: Value = serde_json::from_slice(&long).unwrap();
        assert_eq!(said["hostName"].as_str().unwrap().len(), DISCOVERY_NAME_CHARS);
        // A probe too small for even a nameless answer gets none.
        assert!(discovery_answer("studio", 1, &fp, false, 40).is_none());
    }

    #[test]
    fn device_token_hash_and_revoke() {
        let mut cfg = HostConfig::default();
        assert!(!cfg.enabled, "LAN listener must be off by default");
        let (dev, token) = cfg.add_device("Work MacBook");
        assert_ne!(dev.token_hash, token);
        assert_eq!(cfg.verify_device_token(&token, 0).map(|(id, _)| id).as_deref(), Some(dev.id.as_str()));
        assert!(cfg.verify_device_token("wrong-token", 0).is_none());
        assert!(cfg.revoke_device(&dev.id));
        assert!(cfg.verify_device_token(&token, 0).is_none());
    }

    #[test]
    fn a_sign_in_writes_last_seen_once_a_run_then_hourly_and_the_rest_as_the_engine_stops() {
        let dir = std::env::temp_dir().join(format!("cs-last-seen-{}", rand::random::<u64>()));
        let mut cfg = HostConfig::default();
        let (dev, token) = cfg.add_device("Laptop");
        // Loaded from disk, as a fresh run has it: nothing written yet this run.
        cfg.devices[0].last_seen_saved_ms = None;
        let due = |cfg: &mut HostConfig, at: i64| cfg.verify_device_token(&token, at).unwrap().1;

        assert!(due(&mut cfg, 1_000), "the first sign-in of a run is written");
        cfg.save(&dir).unwrap();
        let written = cfg.devices[0].last_seen_saved_ms.unwrap();
        assert!(!cfg.last_seen_unsaved);
        assert!(!due(&mut cfg, written + 1), "one a moment later is not");
        assert!(!due(&mut cfg, written + LAST_SEEN_SAVE_EVERY_MS - 1));
        assert!(cfg.last_seen_unsaved, "but it is held to write as the engine stops");
        assert!(due(&mut cfg, written + LAST_SEEN_SAVE_EVERY_MS), "an hour on, it is written again");
        assert!(due(&mut cfg, written - 1), "a clock set back does not hold it off");

        // What sign-ins held is written as the engine stops, and only then.
        let at_stop = cfg.devices[0].last_seen_at.clone();
        cfg.save_unsaved(&dir).unwrap();
        assert!(!cfg.last_seen_unsaved);
        let reread = HostConfig::load(&dir);
        assert_eq!(reread.devices[0].id, dev.id);
        assert_eq!(reread.devices[0].last_seen_at, at_stop);
        assert_eq!(reread.devices[0].last_seen_saved_ms, None, "the write time is this run's, never read from disk");
        let before = fs::metadata(host_config_path(&dir)).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        cfg.save_unsaved(&dir).unwrap();
        assert_eq!(fs::metadata(host_config_path(&dir)).unwrap().modified().unwrap(), before, "nothing held, nothing written");
        let _ = fs::remove_dir_all(&dir);
    }
}
