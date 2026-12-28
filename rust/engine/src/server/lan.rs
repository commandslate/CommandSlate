//! Opt-in LAN TLS listener, pairing redemption, device auth and kill switch
//! for `Engine` (`env1`).

use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Map, Value};
use tokio::net::TcpListener;
use tokio::sync::Notify;

use crate::environments::{self, HostConfig, NearbyPairing, PendingPairing, TlsIdentity, DEFAULT_PAIRING_TTL_SECS};
use crate::protocol::{CAPABILITIES, PROTOCOL_VERSION};
use crate::questions::now_ms;
use crate::sync::Locked;
use crate::wire::{reply, ERROR_BAD_REQUEST, ERROR_DEVICE_REVOKED, ERROR_PAIRING_INVALID, ERROR_PROTOCOL_MISMATCH};

use super::{coded_error, log, msg, with_id, ConnOrigin, Engine};

/// How long a LAN peer has to finish its TLS handshake.
const LAN_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a LAN connection has to sign in or start pairing before it is
/// dropped. One waiting on the operator's answer to a nearby pairing stays
/// until that pairing lapses.
pub(super) const LAN_AUTH_TIMEOUT: Duration = Duration::from_secs(15);
/// LAN connections handshaking or not yet signed in, at most, at once.
const LAN_MAX_UNAUTHENTICATED: usize = 16;

/// Runtime state for the opt-in LAN TLS listener.
pub(super) struct LanState {
    pub config: HostConfig,
    pub tls: Option<TlsIdentity>,
    pub listening_addr: Option<SocketAddr>,
    pub stop_listener: Option<Arc<Notify>>,
    /// The open pairing window: its code is redeemed (`pair`), or a nearby
    /// computer asks while it is open (`pairNearby`). One pairing closes it.
    pub pending_pairing: Option<PendingPairing>,
    /// The nearby computer part way through pairing in that window, if any.
    pub nearby: Option<NearbyPairing>,
    /// How many nearby pairings this window has begun. Each one shows a new
    /// host number, so without a cap someone could keep asking until the
    /// digits came out as they wanted (`NEARBY_MAX_TRIES`).
    pub nearby_tries: u32,
}

impl LanState {
    pub fn load(data_root: &Path) -> Self {
        Self {
            config: HostConfig::load(data_root),
            tls: None,
            listening_addr: None,
            stop_listener: None,
            pending_pairing: None,
            nearby: None,
            nearby_tries: 0,
        }
    }

    /// When the pairing window closes, dropping it (and what waits in it) once it has.
    fn pairing_open_until(&mut self, current_ms: i64) -> Option<i64> {
        if self.pending_pairing.as_ref().is_some_and(|p| current_ms > p.expires_at_ms) {
            self.pending_pairing = None;
        }
        if self.pending_pairing.is_none() || self.nearby.as_ref().is_some_and(|n| current_ms > n.expires_at_ms) {
            self.nearby = None;
        }
        self.pending_pairing.as_ref().map(|p| p.expires_at_ms)
    }

    pub fn ensure_tls(&mut self, data_root: &Path) -> Result<TlsIdentity, (&'static str, String)> {
        if let Some(tls) = &self.tls {
            return Ok(tls.clone());
        }
        let tls =
            environments::load_or_create_tls(data_root).map_err(|e| (ERROR_BAD_REQUEST, format!("could not prepare LAN TLS certificate: {e}")))?;
        self.tls = Some(tls.clone());
        Ok(tls)
    }
}

/// Whether `canon` (resolved) is a file a chat holds: below a `shown/` or
/// `dropped/` folder inside the spaces' own folder (`workspaces/`, or the
/// older `boards/`) of `data_root` (resolved). Only folders below that count,
/// so neither a folder of that name above the data root nor the copies this
/// computer keeps of other computers' files (`environments/shown/`) pass.
pub(super) fn shown_file_allowed(data_root: &Path, canon: &Path) -> bool {
    let Ok(rel) = canon.strip_prefix(data_root) else {
        return false;
    };
    let mut parts = rel.components().map(|c| c.as_os_str().to_str());
    if !matches!(parts.next(), Some(Some("workspaces" | "boards"))) {
        return false;
    }
    let parts: Vec<_> = parts.collect();
    // The last part is the file itself, never the folder.
    parts.len() >= 2 && parts[..parts.len() - 1].iter().any(|p| matches!(p, Some("shown" | "dropped")))
}

/// A shown file's stamp: its size and modification time (ns), which change
/// whenever it is written again.
pub(super) fn shown_file_stamp(meta: &std::fs::Metadata) -> String {
    let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    format!("{}-{modified}", meta.len())
}

impl Engine {
    /// Starts the LAN listener at boot only if the operator previously opted in.
    pub(super) async fn maybe_start_lan(self: &Arc<Self>) {
        let should_start = self.lan.locked().config.enabled;
        if should_start {
            if let Err((_, why)) = self.start_lan_listener().await {
                log(format!("[lan] could not start LAN listener: {why}"));
            }
        }
    }

    /// Starts the opt-in LAN TLS listener on `config.bind_addr`.
    pub(super) fn start_lan_listener(
        self: &Arc<Self>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<SocketAddr, (&'static str, String)>> + Send + '_>> {
        Box::pin(async move {
            let (bind_addr, tls) = {
                let mut lan = self.lan.locked();
                if let Some(addr) = lan.listening_addr {
                    return Ok(addr);
                }
                let addr = environments::validate_bind_addr(&lan.config.bind_addr)?;
                let tls = lan.ensure_tls(Path::new(&self.config.data_root))?;
                (addr, tls)
            };

            let listener =
                TcpListener::bind(bind_addr).await.map_err(|e| (ERROR_BAD_REQUEST, format!("could not bind LAN listener on {bind_addr}: {e}")))?;
            let local_addr = listener.local_addr().map_err(|e| (ERROR_BAD_REQUEST, format!("could not read LAN listener address: {e}")))?;

            let stop = Arc::new(Notify::new());
            {
                let mut lan = self.lan.locked();
                // Another concurrent start may have won.
                if let Some(existing) = lan.listening_addr {
                    return Ok(existing);
                }
                lan.listening_addr = Some(local_addr);
                lan.stop_listener = Some(stop.clone());
            }

            log(format!("[lan] TLS listener active on {local_addr} (fp {})", &tls.fingerprint[..16]));
            self.answer_discovery(local_addr, stop.clone(), tls.fingerprint.clone());
            let eng = self.clone();
            let acceptor = tls.acceptor.clone();
            // TLS handshakes under way: with the connections not yet signed in, capped.
            let handshaking = Arc::new(AtomicUsize::new(0));
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        biased;
                        _ = stop.notified() => break,
                        accepted = listener.accept() => {
                            match accepted {
                                Ok((stream, peer)) => {
                                    // Anyone on the network can connect: only so many may wait unsigned-in at once.
                                    if handshaking.load(Ordering::Relaxed) + eng.lan_unauthenticated() >= LAN_MAX_UNAUTHENTICATED {
                                        log(format!("[lan] too many connections not signed in - refusing {peer}"));
                                        drop(stream);
                                        continue;
                                    }
                                    let _ = stream.set_nodelay(true);
                                    let eng = eng.clone();
                                    let acceptor = acceptor.clone();
                                    let handshaking = handshaking.clone();
                                    handshaking.fetch_add(1, Ordering::Relaxed);
                                    tokio::spawn(async move {
                                        let shaken = tokio::time::timeout(LAN_HANDSHAKE_TIMEOUT, acceptor.accept(stream)).await;
                                        handshaking.fetch_sub(1, Ordering::Relaxed);
                                        match shaken {
                                            Ok(Ok(tls_stream)) => {
                                                Box::pin(eng.serve_stream(tls_stream, ConnOrigin::Lan { device_id: None })).await;
                                            }
                                            Ok(Err(e)) => {
                                                log(format!("[lan] TLS handshake from {peer} failed: {e}"));
                                            }
                                            Err(_) => {
                                                log(format!("[lan] TLS handshake from {peer} timed out"));
                                            }
                                        }
                                    });
                                }
                                Err(e) => {
                                    log(format!("[lan] accept error: {e}"));
                                    break;
                                }
                            }
                        }
                    }
                }
                let mut lan = eng.lan.locked();
                // Only this listener's own record: one started since is another's.
                if lan.stop_listener.as_ref().is_some_and(|current| Arc::ptr_eq(current, &stop)) {
                    lan.listening_addr = None;
                    lan.stop_listener = None;
                }
                log(format!("[lan] TLS listener on {local_addr} closed"));
            });

            Ok(local_addr)
        })
    }

    /// Answers discovery probes on the listener's own port over UDP for as
    /// long as that listener is the one open, so a client on the network can
    /// list this computer without being told its address. The answer says
    /// only what the listener already shows anyone who connects (its name,
    /// port and certificate fingerprint) and whether a pairing window is
    /// open; it is no proof of anything, which the pairing itself is.
    ///
    /// Anyone can send a probe with someone else's address on it, so this is
    /// no amplifier: only a full-size probe is answered, never with more
    /// bytes than it had, and no more than `DISCOVERY_ANSWERS_PER_SEC`
    /// answers go out each second, to everyone together.
    fn answer_discovery(self: &Arc<Self>, listening: SocketAddr, stop: Arc<Notify>, fingerprint: String) {
        let eng = self.clone();
        tokio::spawn(async move {
            let socket = match tokio::net::UdpSocket::bind(listening).await {
                Ok(socket) => socket,
                Err(e) => {
                    log(format!("[lan] no discovery on {listening}: {e} - pairing by code still works"));
                    return;
                }
            };
            // Asked once, not per probe: on Unix it runs `hostname`.
            let host_name = environments::host_name();
            // One byte over a probe's size, so a longer datagram reads as longer, not cut to fit.
            let mut buf = vec![0u8; environments::DISCOVERY_PROBE_BYTES + 1];
            let (mut second, mut answered) = (tokio::time::Instant::now(), 0u32);
            loop {
                // The listener's stop is one permit, taken by its accept loop: this looks for itself.
                let received = tokio::time::timeout(std::time::Duration::from_secs(1), socket.recv_from(&mut buf)).await;
                let pairing = {
                    let mut lan = eng.lan.locked();
                    if !lan.stop_listener.as_ref().is_some_and(|current| Arc::ptr_eq(current, &stop)) {
                        break;
                    }
                    lan.pairing_open_until(now_ms()).is_some()
                };
                let Ok(Ok((n, peer))) = received else {
                    continue;
                };
                if !environments::is_discovery_probe(&buf[..n]) || !environments::answers_discovery(peer.ip()) {
                    continue;
                }
                let now = tokio::time::Instant::now();
                if now.duration_since(second) >= Duration::from_secs(1) {
                    (second, answered) = (now, 0);
                }
                if answered >= environments::DISCOVERY_ANSWERS_PER_SEC {
                    continue;
                }
                let Some(here) = environments::discovery_answer(&host_name, listening.port(), &fingerprint, pairing, n) else {
                    continue;
                };
                answered += 1;
                let _ = socket.send_to(&here, peer).await;
            }
        });
    }

    /// Closes only the LAN TCP listener without touching `self.state` (safe to
    /// call while `self.state` is already locked in `Engine::finish`).
    pub(super) fn stop_lan_listener_only(&self) {
        let stop = {
            let mut lan = self.lan.locked();
            lan.listening_addr = None;
            lan.pending_pairing = None;
            lan.nearby = None;
            // Sign-ins since the last write are kept: switching off and shutting down both pass here.
            if let Err(e) = lan.config.save_unsaved(Path::new(&self.config.data_root)) {
                log(format!("[lan] could not record when devices were last seen: {e}"));
            }
            lan.stop_listener.take()
        };
        // `notify_one` keeps a permit, so an accept loop that is spawning a
        // connection rather than waiting still stops on its next pass.
        if let Some(notify) = stop {
            notify.notify_one();
        }
    }

    /// LAN connections that have not signed in (no `hello` with a device token yet).
    fn lan_unauthenticated(&self) -> usize {
        self.state.locked().conns.values().filter(|c| matches!(c.origin, ConnOrigin::Lan { .. }) && !c.authenticated).count()
    }

    /// When a LAN connection that has not signed in is dropped: `LAN_AUTH_TIMEOUT`
    /// after it connected, or while it is the nearby pairing waiting on the
    /// operator, when that pairing lapses. None drops it now.
    pub(super) fn lan_auth_deadline(&self, cid: u64, connected: tokio::time::Instant) -> Option<tokio::time::Instant> {
        let first = connected + LAN_AUTH_TIMEOUT;
        let now = tokio::time::Instant::now();
        if now < first {
            return Some(first);
        }
        let current = now_ms();
        let mut lan = self.lan.locked();
        lan.pairing_open_until(current);
        let waiting = lan.nearby.as_ref().filter(|n| n.cid == cid)?;
        let left = u64::try_from(waiting.expires_at_ms.saturating_sub(current)).ok().filter(|ms| *ms > 0)?;
        Some(now + std::time::Duration::from_millis(left))
    }

    /// Whether the LAN listener is open.
    pub(super) fn lan_listening(&self) -> bool {
        self.lan.locked().listening_addr.is_some()
    }

    /// Whether `device_id` is still paired (not revoked).
    pub(super) fn lan_device_known(&self, device_id: &str) -> bool {
        self.lan.locked().config.devices.iter().any(|d| d.id == device_id)
    }

    /// Kill switch: closes the LAN listener immediately and drops every active
    /// LAN client connection. Loopback connections are untouched.
    pub(super) fn stop_lan_listener(&self) {
        self.stop_lan_listener_only();
        self.disconnect_lan_clients(None);
    }

    /// Drops active LAN connections — all of them when `only_device` is None,
    /// or just those authenticated as `device_id`.
    pub(super) fn disconnect_lan_clients(&self, only_device: Option<&str>) {
        let st = self.state.locked();
        for conn in st.conns.values() {
            let drop = match &conn.origin {
                ConnOrigin::Loopback => false,
                ConnOrigin::Lan { device_id } => match only_device {
                    None => true,
                    Some(target) => device_id.as_deref() == Some(target),
                },
            };
            // A flag the connection's loop reads between requests, so one
            // serving a request now is dropped as soon as it has answered.
            if drop {
                conn.disconnect.send_replace(true);
            }
        }
    }

    pub(super) fn lan_status_payload(&self) -> Result<Map<String, Value>, (&'static str, String)> {
        let active_connections = {
            let st = self.state.locked();
            st.conns.values().filter(|c| matches!(c.origin, ConnOrigin::Lan { .. })).count()
        };
        let mut lan = self.lan.locked();
        let tls = lan.ensure_tls(Path::new(&self.config.data_root))?;
        let addresses = environments::local_lan_addresses();
        let mut body = msg(json!({
            "type": reply::LAN_STATUS,
            "enabled": lan.config.enabled,
            "listening": lan.listening_addr.is_some(),
            "addresses": addresses,
            "fingerprint": tls.fingerprint,
            "hostName": environments::host_name(),
            "reposRoot": lan.config.repos_root,
            "activeConnections": active_connections,
            "devices": lan.config.devices.iter().map(|d| d.to_wire_json()).collect::<Vec<_>>(),
        }));
        if let Some(addr) = lan.listening_addr {
            body.insert("host".into(), addr.ip().to_string().into());
            body.insert("port".into(), addr.port().into());
        }
        if let Some(until) = lan.pairing_open_until(now_ms()) {
            body.insert("pairingOpenUntil".into(), until.into());
        }
        if let Some(asked) = lan.nearby.as_ref().and_then(NearbyPairing::to_wire_json) {
            body.insert("pairingRequest".into(), asked);
        }
        Ok(body)
    }

    pub(super) fn require_loopback(&self, cid: u64) -> Result<(), (&'static str, String)> {
        let is_loopback = self.state.locked().conns.get(&cid).is_some_and(|c| matches!(c.origin, ConnOrigin::Loopback));
        if is_loopback {
            Ok(())
        } else {
            Err((ERROR_BAD_REQUEST, "this request is only allowed on the local loopback connection".into()))
        }
    }

    pub(super) async fn handle_lan_status(self: Arc<Self>, cid: u64, rid: Option<Value>) {
        let reply_msg = match self.require_loopback(cid).and_then(|()| self.lan_status_payload()) {
            Ok(body) => with_id(body, &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_lan_configure(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        if let Err((code, why)) = self.require_loopback(cid) {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, code, &why));
            return;
        }
        let enabled_opt = m.get("enabled").and_then(Value::as_bool);
        let repos_root_opt = m.get("reposRoot").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
        let bind_addr_opt = m.get("bindAddr").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());

        if let Some(addr) = bind_addr_opt {
            if let Err((code, why)) = environments::validate_bind_addr(addr) {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &why));
                return;
            }
        }

        // `lan` is never held while `state` is taken: `Engine::finish` holds
        // `state` and then takes `lan`, so the other order deadlocks.
        let mut restart_needed = false;
        let saved = {
            let mut lan = self.lan.locked();
            if let Some(root) = repos_root_opt {
                lan.config.repos_root = root.to_string();
            }
            if let Some(addr) = bind_addr_opt {
                if lan.config.bind_addr != addr {
                    lan.config.bind_addr = addr.to_string();
                    restart_needed = lan.listening_addr.is_some();
                }
            }
            if let Some(en) = enabled_opt {
                lan.config.enabled = en;
            }
            lan.config.save(Path::new(&self.config.data_root)).map(|()| lan.config.enabled)
        };
        let should_be_enabled = match saved {
            Ok(enabled) => enabled,
            Err(e) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, &format!("could not save LAN config: {e}")));
                return;
            }
        };

        if !should_be_enabled {
            self.stop_lan_listener();
        } else {
            if restart_needed {
                self.stop_lan_listener();
            }
            if let Err((code, why)) = self.start_lan_listener().await {
                {
                    let mut lan = self.lan.locked();
                    lan.config.enabled = false;
                    let _ = lan.config.save(Path::new(&self.config.data_root));
                }
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &why));
                return;
            }
        }

        let reply_msg = match self.lan_status_payload() {
            Ok(body) => with_id(body, &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_lan_create_pairing_code(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        if let Err((code, why)) = self.require_loopback(cid) {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, code, &why));
            return;
        }
        let host_override = m.get("host").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
        let ttl = m.get("ttlSeconds").and_then(Value::as_u64).unwrap_or(DEFAULT_PAIRING_TTL_SECS);

        // Answered after `lan` is released: see the lock order in `handle_lan_configure`.
        let reply_msg = {
            let mut lan = self.lan.locked();
            match lan.listening_addr.ok_or((ERROR_BAD_REQUEST, "enable LAN sharing before creating a pairing code".to_string())).and_then(|addr| {
                let tls = lan.ensure_tls(Path::new(&self.config.data_root))?;
                Ok((addr, tls))
            }) {
                Ok((addr, tls)) => {
                    let pending = PendingPairing::new(ttl);
                    let advertised_host = host_override.unwrap_or_else(|| {
                        if addr.ip().is_unspecified() {
                            environments::local_lan_addresses().into_iter().next().unwrap_or_else(|| "127.0.0.1".into())
                        } else {
                            addr.ip().to_string()
                        }
                    });
                    let host_name = environments::host_name();
                    let code = pending.encode_code(&advertised_host, addr.port(), &tls.fingerprint, &host_name);
                    let expires_at = pending.expires_at_ms;
                    lan.pending_pairing = Some(pending);
                    lan.nearby = None;
                    lan.nearby_tries = 0;
                    with_id(
                        msg(json!({
                            "type": reply::LAN_PAIRING_CODE,
                            "code": code,
                            "host": advertised_host,
                            "port": addr.port(),
                            "fingerprint": tls.fingerprint,
                            "hostName": host_name,
                            "expiresAt": expires_at,
                        })),
                        &rid,
                    )
                }
                Err((code, why)) => coded_error(&rid, code, &why),
            }
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_lan_revoke_device(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        if let Err((code, why)) = self.require_loopback(cid) {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, code, &why));
            return;
        }
        let device_id = m.get("deviceId").and_then(Value::as_str).unwrap_or_default();
        if device_id.is_empty() {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "missing deviceId"));
            return;
        }
        {
            let mut lan = self.lan.locked();
            lan.config.revoke_device(device_id);
            let _ = lan.config.save(Path::new(&self.config.data_root));
        }
        // Immediately drop any live connections authenticated as this device.
        self.disconnect_lan_clients(Some(device_id));

        let reply_msg = match self.lan_status_payload() {
            Ok(body) => with_id(body, &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    /// Redeems a single-use pairing code on a LAN TLS connection.
    pub(super) fn handle_pair_request(&self, cid: u64, m: &Map<String, Value>, rid: &Option<Value>) -> bool {
        let is_lan = self.state.locked().conns.get(&cid).is_some_and(|c| matches!(c.origin, ConnOrigin::Lan { .. }));
        if !is_lan {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(rid, ERROR_BAD_REQUEST, "pairing is only served on the LAN TLS listener"));
            return false;
        }
        if let Some(ver) = m.get("protocolVersion").and_then(Value::as_i64) {
            if ver != PROTOCOL_VERSION {
                let st = self.state.locked();
                self.reply(
                    &st,
                    cid,
                    coded_error(
                        rid,
                        ERROR_PROTOCOL_MISMATCH,
                        &format!("protocol version mismatch: host speaks v{PROTOCOL_VERSION}, client asked for v{ver}"),
                    ),
                );
                return false;
            }
        }
        let secret = m.get("secret").and_then(Value::as_str).unwrap_or_default();
        let device_name = m.get("deviceName").and_then(Value::as_str).unwrap_or("Remote client");

        let paired = {
            let mut lan = self.lan.locked();
            match environments::redeem_pairing(&mut lan.pending_pairing, secret, now_ms()) {
                Ok(()) => {
                    let (device, raw_token) = lan.config.add_device(device_name);
                    if let Err(e) = lan.config.save(Path::new(&self.config.data_root)) {
                        Err((ERROR_BAD_REQUEST, format!("could not save paired device: {e}")))
                    } else {
                        Ok((device, raw_token))
                    }
                }
                Err(e) => Err(e),
            }
        };

        let st = self.state.locked();
        match paired {
            Ok((device, raw_token)) => {
                log(format!("[lan] paired device {} ({})", device.id, device.name));
                self.reply(
                    &st,
                    cid,
                    with_id(
                        msg(json!({
                            "type": reply::PAIRED,
                            "deviceId": device.id,
                            "deviceToken": raw_token,
                            "hostName": environments::host_name(),
                            "protocolVersion": PROTOCOL_VERSION,
                            "capabilities": CAPABILITIES.as_slice(),
                        })),
                        rid,
                    ),
                );
                // Keep connection open or let client reconnect with hello + deviceToken;
                // returning true lets the reply flush cleanly before client closes.
                true
            }
            Err((code, why)) => {
                log(format!("[lan] pairing refused for client {cid}: {code}"));
                self.reply(&st, cid, coded_error(rid, code, &why));
                false
            }
        }
    }

    /// Refuses a pairing request that is not on the LAN listener or speaks another protocol version.
    fn pairing_allowed(&self, cid: u64, m: &Map<String, Value>) -> Result<(), (&'static str, String)> {
        let is_lan = self.state.locked().conns.get(&cid).is_some_and(|c| matches!(c.origin, ConnOrigin::Lan { .. }));
        if !is_lan {
            return Err((ERROR_BAD_REQUEST, "pairing is only served on the LAN TLS listener".into()));
        }
        match m.get("protocolVersion").and_then(Value::as_i64) {
            Some(ver) if ver != PROTOCOL_VERSION => {
                Err((ERROR_PROTOCOL_MISMATCH, format!("protocol version mismatch: host speaks v{PROTOCOL_VERSION}, client asked for v{ver}")))
            }
            _ => Ok(()),
        }
    }

    /// `pairNearby`: a computer on the network starts pairing with no code
    /// carried over. Served only while the operator has a pairing window
    /// open, and to one computer at a time. It commits to its number here and
    /// is shown the host's; nothing is granted.
    pub(super) fn handle_pair_nearby(&self, cid: u64, m: &Map<String, Value>, rid: &Option<Value>) -> bool {
        let commit = m.get("commit").and_then(Value::as_str).unwrap_or_default();
        let device_name = m.get("deviceName").and_then(Value::as_str).unwrap_or("Remote client");
        let begun = self.pairing_allowed(cid, m).and_then(|()| {
            if commit.len() != 64 || environments::unhex(commit).is_none() {
                return Err((ERROR_BAD_REQUEST, "commit must be a SHA-256 in hex".to_string()));
            }
            let now = now_ms();
            let mut lan = self.lan.locked();
            if lan.pairing_open_until(now).is_none() {
                return Err((ERROR_PAIRING_INVALID, "this computer is not accepting pairing right now; start pairing on it first".to_string()));
            }
            // One the operator is looking at is not swapped for another under them.
            if lan.nearby.as_ref().is_some_and(|n| n.shown.is_some() && n.cid != cid) {
                return Err((ERROR_PAIRING_INVALID, "another computer is waiting to pair; try again once it has been answered".to_string()));
            }
            // A connection asks once: asking again would be another draw of the host's number.
            if lan.nearby.as_ref().is_some_and(|n| n.cid == cid) {
                lan.nearby = None;
                return Err((ERROR_PAIRING_INVALID, "this connection has already asked to pair".to_string()));
            }
            // Each request is a fresh draw of the digits. A few cover a
            // cancelled or mistyped attempt; past that someone may be trying
            // for a match, and the window closes until the operator reopens it.
            if lan.nearby_tries >= environments::NEARBY_MAX_TRIES {
                lan.pending_pairing = None;
                lan.nearby = None;
                log(format!("[lan] pairing window closed after {} nearby requests", lan.nearby_tries));
                return Err((ERROR_PAIRING_INVALID, "too many pairing requests; start pairing on that computer again".to_string()));
            }
            lan.nearby_tries += 1;
            let asked = NearbyPairing::new(cid, commit, device_name, now);
            let challenge = json!({
                "type": reply::PAIR_NEARBY_CHALLENGE,
                "requestId": asked.request_id,
                "hostNonce": environments::hex(&asked.host_nonce),
                "hostName": environments::host_name(),
                "expiresAt": asked.expires_at_ms,
            });
            lan.nearby = Some(asked);
            Ok(challenge)
        });
        let st = self.state.locked();
        match begun {
            Ok(challenge) => {
                self.reply(&st, cid, with_id(msg(challenge), rid));
                true
            }
            Err((code, why)) => {
                log(format!("[lan] nearby pairing refused for client {cid}: {code}"));
                self.reply(&st, cid, coded_error(rid, code, &why));
                false
            }
        }
    }

    /// `pairNearbyReveal`: the client shows the number it committed to. The
    /// digits are now the operator's to compare (`lanStatus`), and this
    /// request is answered when they decide (`lanAnswerPairing`), not here.
    pub(super) fn handle_pair_nearby_reveal(&self, cid: u64, m: &Map<String, Value>, rid: &Option<Value>) -> bool {
        let request_id = m.get("requestId").and_then(Value::as_str).unwrap_or_default();
        let nonce = m.get("nonce").and_then(Value::as_str).unwrap_or_default();
        let shown = {
            let mut lan = self.lan.locked();
            lan.pairing_open_until(now_ms());
            let fingerprint = lan.ensure_tls(Path::new(&self.config.data_root)).map(|tls| tls.fingerprint);
            let digits = match (&lan.nearby, fingerprint) {
                (Some(asked), Ok(fingerprint)) if asked.cid == cid && asked.request_id == request_id && asked.shown.is_none() => {
                    asked.reveal(&fingerprint, nonce)
                }
                _ => None,
            };
            match digits {
                Some(digits) => {
                    if let Some(asked) = lan.nearby.as_mut() {
                        asked.shown = Some((digits, rid.clone()));
                    }
                    true
                }
                None => {
                    // A wrong number ends this client's request; another's is left alone.
                    if lan.nearby.as_ref().is_some_and(|n| n.cid == cid) {
                        lan.nearby = None;
                    }
                    false
                }
            }
        };
        if !shown {
            log(format!("[lan] nearby pairing reveal refused for client {cid}"));
            let st = self.state.locked();
            self.reply(
                &st,
                cid,
                coded_error(rid, ERROR_PAIRING_INVALID, "that pairing request is not open, or the number shown is not the one committed to"),
            );
        }
        shown
    }

    /// Forgets the nearby pairing `cid` was part way through: called as its
    /// connection goes, so the operator is not asked about a computer that left.
    pub(super) fn forget_nearby_pairing(&self, cid: u64) {
        let mut lan = self.lan.locked();
        if lan.nearby.as_ref().is_some_and(|n| n.cid == cid) {
            lan.nearby = None;
        }
    }

    /// `lanAnswerPairing`: the operator's answer to the nearby computer whose
    /// digits `lanStatus` shows. A yes mints its device token, answers its
    /// waiting `pairNearbyReveal` with `paired`, and closes the pairing window.
    pub(super) async fn handle_lan_answer_pairing(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        if let Err((code, why)) = self.require_loopback(cid) {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, code, &why));
            return;
        }
        let request_id = m.get("requestId").and_then(Value::as_str).unwrap_or_default();
        let Some(approve) = m.get("approve").and_then(Value::as_bool) else {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "approve must be true or false"));
            return;
        };
        // What the waiting client is told, and where: decided under `lan`, sent after it is released.
        let answered: Result<(u64, Value), (&'static str, String)> = {
            let mut lan = self.lan.locked();
            lan.pairing_open_until(now_ms());
            match lan.nearby.take() {
                Some(asked) if asked.request_id == request_id && asked.shown.is_some() => {
                    let their_rid = asked.shown.as_ref().and_then(|(_, rid)| rid.clone());
                    if approve {
                        let (device, raw_token) = lan.config.add_device(&asked.device_name);
                        match lan.config.save(Path::new(&self.config.data_root)) {
                            Ok(()) => {
                                lan.pending_pairing = None;
                                log(format!("[lan] paired nearby device {} ({})", device.id, device.name));
                                let paired = msg(json!({
                                    "type": reply::PAIRED,
                                    "deviceId": device.id,
                                    "deviceToken": raw_token,
                                    "hostName": environments::host_name(),
                                    "protocolVersion": PROTOCOL_VERSION,
                                    "capabilities": CAPABILITIES.as_slice(),
                                }));
                                Ok((asked.cid, with_id(paired, &their_rid)))
                            }
                            Err(e) => {
                                lan.config.revoke_device(&device.id);
                                Err((ERROR_BAD_REQUEST, format!("could not save paired device: {e}")))
                            }
                        }
                    } else {
                        log(format!("[lan] nearby pairing with {} refused by the operator", asked.device_name));
                        Ok((asked.cid, coded_error(&their_rid, ERROR_PAIRING_INVALID, "pairing was refused on that computer")))
                    }
                }
                other => {
                    lan.nearby = other;
                    Err((ERROR_PAIRING_INVALID, "that pairing request is no longer waiting".into()))
                }
            }
        };
        let reply_msg = match answered {
            Ok((their_cid, their_answer)) => {
                {
                    let st = self.state.locked();
                    self.reply(&st, their_cid, their_answer);
                }
                match self.lan_status_payload() {
                    Ok(body) => with_id(body, &rid),
                    Err((code, why)) => coded_error(&rid, code, &why),
                }
            }
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    /// Authenticates a `hello` on a LAN TLS connection using a per-device token.
    /// Never accepts the loopback token.
    pub(super) fn authenticate_lan_hello(&self, offered_device_token: Option<&str>) -> Result<String, (&'static str, String)> {
        let Some(token) = offered_device_token.filter(|t| !t.is_empty()) else {
            return Err((ERROR_DEVICE_REVOKED, "missing device token".into()));
        };
        let mut lan = self.lan.locked();
        let Some((device_id, due)) = lan.config.verify_device_token(token, now_ms()) else {
            return Err((ERROR_DEVICE_REVOKED, "device token is unknown or has been revoked".into()));
        };
        // Last seen is shown from memory; the disk gets it once a run, then hourly, not per sign-in.
        if due {
            if let Err(e) = lan.config.save(Path::new(&self.config.data_root)) {
                log(format!("[lan] could not record when {device_id} was last seen: {e}"));
            }
        }
        Ok(device_id)
    }

    /// Reads a file under a thread's `shown/` or `dropped/` folder for `cs-file:`
    /// links on remote threads (Section 6).
    ///
    /// With [unless_stamp], the stamp of the copy the client holds: when the
    /// file's own is the same it answers `unchanged` with no bytes, so a
    /// client can check its copy is current without fetching it again.
    pub(super) fn read_shown_file_reply(&self, path_str: &str, unless_stamp: Option<&str>) -> Result<Map<String, Value>, (&'static str, String)> {
        let path = Path::new(path_str);
        if !path.is_absolute() {
            return Err((ERROR_BAD_REQUEST, "path must be absolute".into()));
        }
        let canon = std::fs::canonicalize(path).map_err(|_| (ERROR_BAD_REQUEST, "file not found".into()))?;
        let data_root = std::fs::canonicalize(Path::new(&self.config.data_root)).unwrap_or_else(|_| Path::new(&self.config.data_root).to_path_buf());
        if !shown_file_allowed(&data_root, &canon) || !canon.is_file() {
            return Err((ERROR_BAD_REQUEST, "only files inside a chat's shown or dropped folder can be read".into()));
        }
        let meta = std::fs::metadata(&canon).map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?;
        if meta.len() > 16 * 1024 * 1024 {
            return Err((ERROR_BAD_REQUEST, "file is too large to transfer".into()));
        }
        // Taken before the read: a file written meanwhile goes with an older
        // stamp, which the next check finds out of date and fetches again.
        let stamp = shown_file_stamp(&meta);
        let unchanged = unless_stamp == Some(stamp.as_str());
        let bytes = if unchanged { Vec::new() } else { std::fs::read(&canon).map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))? };
        let ext = canon.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "html" | "htm" => "text/html; charset=utf-8",
            "md" | "txt" | "mmd" => "text/plain; charset=utf-8",
            "json" => "application/json",
            "pdf" => "application/pdf",
            _ => "application/octet-stream",
        };
        let mut body = msg(json!({
            "type": reply::SHOWN_FILE_DATA,
            "path": path_str,
            "mime": mime,
            "base64": base64::engine::general_purpose::STANDARD.encode(bytes),
            "stamp": stamp,
        }));
        if unchanged {
            body.insert("unchanged".into(), true.into());
        }
        Ok(body)
    }

    pub(super) async fn handle_ensure_shared_id(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        let workspace_dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let data_root = self.config.data_root.clone();
        let res = tokio::task::spawn_blocking(move || crate::environment_sync::ensure_shared_id(Path::new(&data_root), &workspace_dir)).await;
        let reply_msg = match res {
            Ok(Ok(val)) => with_id(msg(val), &rid),
            Ok(Err((code, why))) => coded_error(&rid, code, &why),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_mirror_workspace(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        let shared_id = m.get("sharedId").and_then(Value::as_str).unwrap_or_default().to_string();
        let name = m.get("name").and_then(Value::as_str).unwrap_or("workspace").to_string();
        let display_name = m.get("displayName").and_then(Value::as_str).map(String::from);
        let folder_colors = m.get("folderColors").and_then(Value::as_object).cloned();
        let source_name = m.get("sourceName").and_then(Value::as_str).unwrap_or("Remote computer").to_string();
        let removed = m.get("removed").and_then(Value::as_bool).unwrap_or(false);
        let hidden = m.get("hidden").and_then(Value::as_bool).unwrap_or(false);
        let links = m.get("links").and_then(Value::as_bool).unwrap_or(false);
        let link_only = links && m.get("linkOnly").and_then(Value::as_bool).unwrap_or(false);
        let repos = m
            .get("repos")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let name = item.get("name")?.as_str()?.to_string();
                        let remote_url = item.get("remoteUrl")?.as_str()?.to_string();
                        let default_branch = item.get("defaultBranch").and_then(Value::as_str).map(String::from);
                        Some(crate::environment_sync::MirrorRepoDef { name, remote_url, default_branch })
                    })
                    .collect()
            })
            .unwrap_or_default();

        // The source's own icon as a data URL, "" for none; a sender that does not say leaves the mirror's as it is.
        let icon = m.get("icon").and_then(Value::as_str).map(String::from);

        let req = crate::environment_sync::MirrorWorkspaceRequest {
            shared_id,
            name,
            display_name,
            folder_colors,
            source_name,
            repos,
            removed,
            hidden,
            links,
            link_only,
        };
        let repos_root = self.lan.locked().config.repos_root.clone();
        let data_root = self.config.data_root.clone();
        let res = tokio::task::spawn_blocking(move || {
            let root = Path::new(&data_root);
            // A space of this computer's own keeps its picture, and is news here only the first time.
            if let Some((val, made)) = crate::environment_sync::link_own_space(root, &req)? {
                return Ok((val, made));
            }
            let val = crate::environment_sync::mirror_workspace(root, &repos_root, &req)?;
            let dir = val.get("workspaceDir").and_then(Value::as_str).filter(|d| !d.is_empty());
            if let (Some(icon), Some(dir), false) = (icon, dir, req.removed) {
                // A picture this computer will not take leaves the mirror without one; the space itself is mirrored.
                if let Err((_, why)) = crate::workspace_icon::set_from_data_url(Path::new(dir), &icon) {
                    eprintln!("mirrorWorkspace: could not take the space's icon: {why}");
                }
            }
            Ok((val, true))
        })
        .await;
        let mut written = None;
        let reply_msg = match res {
            Ok(Ok((val, wrote))) => {
                written = val.get("workspaceDir").filter(|_| wrote).and_then(Value::as_str).map(String::from);
                with_id(msg(val), &rid)
            }
            Ok(Err((code, why))) => coded_error(&rid, code, &why),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        let st = self.state.locked();
        // The app open on this computer lists its spaces from workspaces.json,
        // and is told that another computer has just written one.
        if let Some(workspace_dir) = written {
            let event = json!({ "type": reply::WORKSPACES_CHANGED, "workspaceDir": workspace_dir });
            for conn in st.conns.values().filter(|c| c.watches_threads) {
                conn.control(event.clone());
            }
        }
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_link_host_folder(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        let workspace_dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let folder = m.get("folder").and_then(Value::as_str).unwrap_or_default().to_string();
        let data_root = self.config.data_root.clone();
        let res =
            tokio::task::spawn_blocking(move || crate::environment_sync::link_host_folder(Path::new(&data_root), &workspace_dir, &folder)).await;
        let mut written = None;
        let reply_msg = match res {
            Ok(Ok(val)) => {
                written = val.get("workspaceDir").and_then(Value::as_str).map(String::from);
                with_id(msg(val), &rid)
            }
            Ok(Err((code, why))) => coded_error(&rid, code, &why),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        let st = self.state.locked();
        // As a mirror does: the app open on this computer rereads the space's folders.
        if let Some(workspace_dir) = written {
            let event = json!({ "type": reply::WORKSPACES_CHANGED, "workspaceDir": workspace_dir });
            for conn in st.conns.values().filter(|c| c.watches_threads) {
                conn.control(event.clone());
            }
        }
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_prepare_mirrored_repos(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        let workspace_dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let repo_urls: Option<Vec<String>> =
            m.get("repoUrls").and_then(Value::as_array).map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect());
        let data_root = self.config.data_root.clone();
        let eng = self.clone();
        let res = tokio::task::spawn_blocking(move || {
            crate::environment_sync::prepare_mirrored_repos(Path::new(&data_root), &workspace_dir, repo_urls.as_deref(), |ev| {
                let mut notice = json!({
                    "type": reply::CLONE_PROGRESS,
                    "workspaceDir": ev.workspace_dir,
                    "repo": ev.repo,
                    "remoteUrl": ev.remote_url,
                    "phase": ev.phase,
                });
                if let Some(pct) = ev.percent {
                    notice["percent"] = json!(pct);
                }
                if let Some(msg_text) = ev.message {
                    notice["message"] = json!(msg_text);
                }
                if let Some(path) = ev.path {
                    notice["path"] = json!(path);
                }
                let st = eng.state.locked();
                eng.reply(&st, cid, notice);
            })
        })
        .await;
        let reply_msg = match res {
            Ok(Ok(val)) => with_id(msg(val), &rid),
            Ok(Err((code, why))) => coded_error(&rid, code, &why),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }

    pub(super) async fn handle_preflight_remote_thread(self: Arc<Self>, cid: u64, m: Map<String, Value>, rid: Option<Value>) {
        let folders: Vec<String> = m
            .get("folders")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        let base_branch = m.get("baseBranch").and_then(Value::as_str).map(String::from);
        let res = tokio::task::spawn_blocking(move || crate::environment_sync::preflight_remote_thread(&folders, base_branch.as_deref())).await;
        let reply_msg = match res {
            Ok(val) => with_id(msg(val), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply_msg);
    }
}

#[cfg(test)]
mod tests {
    use super::shown_file_allowed;
    use std::path::Path;

    #[test]
    fn only_a_chats_own_shown_or_dropped_files_are_served() {
        let root = Path::new("/data/shown");
        let allowed = |p: &str| shown_file_allowed(root, Path::new(p));
        assert!(allowed("/data/shown/workspaces/demo/threads/t-1/shown/page.html"));
        assert!(allowed("/data/shown/workspaces/demo/shown/a.png"));
        assert!(allowed("/data/shown/boards/demo/threads/t-1/dropped/shot.png"));
        // A `shown` above the data root, or the copies of other computers' files, are not a chat's.
        assert!(!allowed("/data/shown/environments/tls-key.der"));
        assert!(!allowed("/data/shown/environments/shown/env-1/abc/page.html"));
        assert!(!allowed("/data/shown/daemon.endpoint"));
        // A file named `shown` is not a folder of that name.
        assert!(!allowed("/data/shown/workspaces/demo/shown"));
        assert!(!allowed("/elsewhere/workspaces/demo/shown/a.png"));
    }
}
