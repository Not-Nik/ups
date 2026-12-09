// ups (c) Nikolas Wipper 2026

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! The HTTPS listener. warp 0.3 can terminate TLS itself, but only with rustls 0.21,
//! which has no post-quantum key exchange. This accepts the connections with rustls
//! 0.23 and aws-lc-rs instead: they prefer the X25519MLKEM768 hybrid and fall back to
//! the classical groups for a client that does not offer it. Each connection is then
//! handed to hyper, with the routes as its service.

use std::error::Error;
use std::io;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::TlsAcceptor;
use warp::hyper::server::conn::Http;
use warp::hyper::service::Service;
use warp::hyper::{Body, Request, Response};

/// How long a client gets to finish the handshake, so that one which opens a
/// connection and then says nothing does not hold it forever.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// The address a request came from, in the request's extensions. warp only knows the
/// remote address of connections it accepted itself, so `warp::addr::remote()` is None
/// behind this listener; read it with `warp::ext::optional::<PeerAddr>()` instead.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PeerAddr(pub SocketAddr);

/// The TLS configuration for a certificate chain and its private key, both PEM files.
pub fn server_config(
    cert_path: impl AsRef<Path>,
    key_path: impl AsRef<Path>,
) -> Result<ServerConfig, String> {
    let (cert_path, key_path) = (cert_path.as_ref(), key_path.as_ref());

    let certs = CertificateDer::pem_file_iter(cert_path)
        .and_then(|certs| certs.collect::<Result<Vec<_>, _>>())
        .map_err(|e| format!("{}: {e}", cert_path.display()))?;
    if certs.is_empty() {
        return Err(format!("{}: no certificate", cert_path.display()));
    }
    let key = PrivateKeyDer::from_pem_file(key_path)
        .map_err(|e| format!("{}: {e}", key_path.display()))?;

    // The aws-lc-rs provider (tokio-rustls's default) is the one with ML-KEM, and its
    // default key exchange groups put X25519MLKEM768 first.
    let mut config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("{}: {e}", key_path.display()))?;
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(config)
}

/// Serves `service` over TLS on `listener`, forever. Every request carries the
/// connection's [`PeerAddr`].
pub async fn serve<S>(listener: TcpListener, config: Arc<ServerConfig>, service: S)
where
    S: Service<Request<Body>, Response = Response<Body>> + Clone + Send + 'static,
    S::Future: Send + 'static,
    S::Error: Into<Box<dyn Error + Send + Sync>>,
{
    let acceptor = TlsAcceptor::from(config);

    loop {
        let (tcp, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) if is_connection_error(&e) => continue,
            Err(e) => {
                // Out of file descriptors, most likely. Waiting lets some connections
                // finish; trying again at once would only spin.
                log::error!("accept failed: {e}");
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        let acceptor = acceptor.clone();
        let service = WithPeerAddr {
            inner: service.clone(),
            peer,
        };

        // The handshake happens in the connection's own task: a slow client must not
        // keep the next one from being accepted.
        tokio::spawn(async move {
            let _ = tcp.set_nodelay(true);
            let tls = match tokio::time::timeout(HANDSHAKE_TIMEOUT, acceptor.accept(tcp)).await {
                Ok(Ok(tls)) => tls,
                Ok(Err(e)) => return log::debug!("TLS handshake with {peer} failed: {e}"),
                Err(_) => return log::debug!("TLS handshake with {peer} timed out"),
            };
            if let Err(e) = Http::new().serve_connection(tls, service).await {
                log::debug!("connection from {peer} failed: {e}");
            }
        });
    }
}

/// An accept error that concerns the one connection that was being accepted, not the
/// listener.
fn is_connection_error(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::ConnectionRefused
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
    )
}

/// Puts the connection's peer address into every request before the inner service
/// sees it.
struct WithPeerAddr<S> {
    inner: S,
    peer: SocketAddr,
}

impl<S: Service<Request<Body>>> Service<Request<Body>> for WithPeerAddr<S> {
    type Response = S::Response;
    type Error = S::Error;
    type Future = S::Future;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, mut req: Request<Body>) -> Self::Future {
        req.extensions_mut().insert(PeerAddr(self.peer));
        self.inner.call(req)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio_rustls::rustls::crypto::aws_lc_rs;
    use tokio_rustls::rustls::crypto::CryptoProvider;
    use tokio_rustls::rustls::pki_types::ServerName;
    use tokio_rustls::rustls::{ClientConfig, NamedGroup, RootCertStore};
    use tokio_rustls::TlsConnector;
    use warp::Filter;

    /// A server for "localhost" with a self-signed certificate, answering every request
    /// with the peer address it saw. Returns its address and the certificate to trust.
    async fn start_server(name: &str) -> (SocketAddr, CertificateDer<'static>) {
        let rcgen::CertifiedKey { cert, signing_key } =
            rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();

        let dir = std::env::temp_dir().join(format!("ups-tls-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (cert_path, key_path) = (dir.join("fullchain.pem"), dir.join("privkey.pem"));
        std::fs::write(&cert_path, cert.pem()).unwrap();
        std::fs::write(&key_path, signing_key.serialize_pem()).unwrap();
        let config = server_config(&cert_path, &key_path).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();

        let routes = warp::ext::optional::<PeerAddr>().map(|peer: Option<PeerAddr>| match peer {
            Some(PeerAddr(addr)) => format!("peer={addr};"),
            None => "peer=unknown;".to_string(),
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(serve(listener, Arc::new(config), warp::service(routes)));

        (addr, cert.der().clone())
    }

    /// Makes one request with the given provider's key exchange groups. Returns the
    /// group the handshake settled on, the client's own address, and the response.
    async fn request(
        server: SocketAddr,
        cert: CertificateDer<'static>,
        provider: CryptoProvider,
    ) -> (NamedGroup, SocketAddr, String) {
        let mut roots = RootCertStore::empty();
        roots.add(cert).unwrap();
        let config = ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();

        let tcp = TcpStream::connect(server).await.unwrap();
        let local = tcp.local_addr().unwrap();
        let mut tls = TlsConnector::from(Arc::new(config))
            .connect(ServerName::try_from("localhost").unwrap(), tcp)
            .await
            .unwrap();
        let group = tls
            .get_ref()
            .1
            .negotiated_key_exchange_group()
            .unwrap()
            .name();

        tls.write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut response = String::new();
        tls.read_to_string(&mut response).await.unwrap();

        (group, local, response)
    }

    #[tokio::test]
    async fn a_client_that_offers_the_hybrid_gets_post_quantum_key_exchange() {
        let (server, cert) = start_server("hybrid").await;

        let (group, local, response) = request(server, cert, aws_lc_rs::default_provider()).await;

        assert_eq!(group, NamedGroup::X25519MLKEM768);
        assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
        assert!(response.contains(&format!("peer={local};")), "{response}");
    }

    #[tokio::test]
    async fn a_classical_only_client_still_connects() {
        let (server, cert) = start_server("classical").await;
        let provider = CryptoProvider {
            kx_groups: vec![aws_lc_rs::kx_group::X25519],
            ..aws_lc_rs::default_provider()
        };

        let (group, _, response) = request(server, cert, provider).await;

        assert_eq!(group, NamedGroup::X25519);
        assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
    }

    #[tokio::test]
    async fn a_missing_certificate_file_is_named_in_the_error() {
        let err = server_config("no/such/fullchain.pem", "no/such/privkey.pem").unwrap_err();

        assert!(err.starts_with("no/such/fullchain.pem: "), "{err}");
    }
}
