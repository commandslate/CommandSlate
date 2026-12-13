// TLS for every call the engine makes: rustls on aws-lc-rs, whose key
// exchange offers X25519MLKEM768 first, so a server that speaks it agrees a
// key a quantum computer cannot later recover from a recording. A server
// without it falls back to X25519.

use std::sync::Arc;

use rustls::crypto::CryptoProvider;

/// The process's provider, set once: ureq is handed it by [ureq_tls].
pub fn provider() -> Arc<CryptoProvider> {
    if let Some(p) = CryptoProvider::get_default() {
        return p.clone();
    }
    // Another thread may win the race; either way the default is now set.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    CryptoProvider::get_default().expect("a provider was just installed").clone()
}

/// ureq's TLS on [provider], for every agent.
pub fn ureq_tls() -> ureq::tls::TlsConfig {
    ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::Rustls).unversioned_rustls_crypto_provider(provider()).build()
}
