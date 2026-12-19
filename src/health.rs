//! The container's health check. The image has no shell or curl, so the binary asks itself.

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(3);

/// Asks the server listening on `bind` whether it's up.
pub fn check(bind: SocketAddr) -> Result<(), String> {
    let address = SocketAddr::new(reachable(bind.ip()), bind.port());
    let response = request(address).map_err(|error| format!("{address}: {error}"))?;
    if response.starts_with("HTTP/1.1 200 ") {
        Ok(())
    } else {
        Err(format!(
            "{address}: unexpected response: {}",
            response.lines().next().unwrap_or("")
        ))
    }
}

/// A server listening on every address is reached through loopback.
fn reachable(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(ip) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
        IpAddr::V6(ip) if ip.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
        ip => ip,
    }
}

fn request(address: SocketAddr) -> std::io::Result<String> {
    let mut stream = TcpStream::connect_timeout(&address, TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    stream.write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let mut response = String::new();
    stream.take(4096).read_to_string(&mut response)?;
    Ok(response)
}
