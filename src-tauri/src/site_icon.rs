//! The icon of a website, for the logo of a plugin that has a web address and declares no icon of its own
//! (the Plugins page): `https://<host>/favicon.ico`, else the same at the site's base domain, fetched once
//! at run time from public addresses only, checked to be an image, and kept in `<data_dir>/site-icons` as a
//! data: URI (an empty file when the site has none, asked again after a week). Debug builds fetch nothing
//! unless CLAUDERUST_SITE_ICONS is set, so a dev copy or a test never downloads anyone's logo.

use crate::error::AppResult;
use crate::state::AppState;
use base64::Engine;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

/// A bigger file is no favicon.
const MAX_BYTES: usize = 200 * 1024;
/// How long "this site has no icon" is believed.
const RETRY_AFTER: Duration = Duration::from_secs(7 * 24 * 3600);

/// `host` when it may be asked for an icon: a public-looking domain name (letters, digits, dots and dashes,
/// a dot in it), not an address and not this machine's or a local network's name.
pub fn valid_host(host: &str) -> Option<String> {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let ok = !h.is_empty()
        && h.len() <= 253
        && h.contains('.')
        && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !h.split('.').any(|l| l.is_empty() || l.starts_with('-') || l.ends_with('-'))
        && h.parse::<std::net::Ipv4Addr>().is_err()
        && !["localhost", "local", "internal", "lan", "home", "test", "invalid"].iter().any(|s| h == *s || h.ends_with(&format!(".{s}")));
    ok.then_some(h)
}

/// The site `host` belongs to: its last two labels, three when the second last is a short second-level name
/// under a country code ("co.uk", "com.tr"); `None` when that is `host` itself or `host` is an address.
pub fn base_domain(host: &str) -> Option<String> {
    let labels: Vec<&str> = host.split('.').collect();
    let n = labels.len();
    // (no top-level domain starts with a digit: an IP address, with or without a port)
    if labels[n - 1].starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let keep = if n >= 3 && labels[n - 1].len() == 2 && labels[n - 2].len() <= 3 { 3 } else { 2 };
    (n > keep).then(|| labels[n - keep..].join("."))
}

/// The image type of `bytes` by their first bytes (or, for SVG, its text), never by what the server says.
pub fn image_type(bytes: &[u8]) -> Option<&'static str> {
    let starts = |p: &[u8]| bytes.starts_with(p);
    if starts(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if starts(&[0, 0, 1, 0]) {
        Some("image/x-icon")
    } else if starts(b"GIF87a") || starts(b"GIF89a") {
        Some("image/gif")
    } else if starts(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.len() > 12 && starts(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_ascii_lowercase();
        let head = head.trim_start_matches('\u{feff}').trim_start();
        ((head.starts_with("<svg") || head.starts_with("<?xml")) && head.contains("<svg")).then_some("image/svg+xml")
    }
}

/// Where the icon of `host` is kept.
fn kept(dir: &Path, host: &str) -> PathBuf {
    let name: String = host.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' }).collect();
    dir.join(format!("{name}.txt"))
}

/// What is kept for `host`: `Some(Some(uri))` an icon, `Some(None)` none lately, `None` nothing (or too old).
fn read_kept(dir: &Path, host: &str, now: SystemTime) -> Option<Option<String>> {
    let path = kept(dir, host);
    let text = std::fs::read_to_string(&path).ok()?;
    if text.starts_with("data:image/") {
        return Some(Some(text));
    }
    let age = std::fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok())?;
    (age < RETRY_AFTER).then_some(None)
}

/// The favicon at `url` as a data: URI, or `None` (no answer, not an image, too big).
async fn fetch(client: &reqwest::Client, url: &str) -> Option<String> {
    let mut r = client.get(url).timeout(Duration::from_secs(10)).send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.ok()? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BYTES {
            return None;
        }
    }
    let mime = image_type(&bytes)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

/// Redirects to https only, a few.
fn redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|a| if a.previous().len() < 4 && a.url().scheme() == "https" { a.follow() } else { a.stop() })
}

/// The icon of `host` from `scheme://host/favicon.ico`, else its base domain's; kept in `dir` either way.
async fn icon_of(client: &reqwest::Client, scheme: &str, dir: &Path, host: &str) -> Option<String> {
    if let Some(k) = read_kept(dir, host, SystemTime::now()) {
        return k;
    }
    let mut found = fetch(client, &format!("{scheme}://{host}/favicon.ico")).await;
    if found.is_none() {
        if let Some(base) = base_domain(host) {
            found = fetch(client, &format!("{scheme}://{base}/favicon.ico")).await;
        }
    }
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(kept(dir, host), found.as_deref().unwrap_or(""));
    found
}

/// The icon of website `host` as a data: URI, or null when it has none (or isn't a public site's name).
#[tauri::command]
pub async fn site_icon(state: tauri::State<'_, Arc<AppState>>, host: String) -> AppResult<Option<String>> {
    if cfg!(debug_assertions) && std::env::var_os("CLAUDERUST_SITE_ICONS").is_none() {
        return Ok(None);
    }
    let Some(host) = valid_host(&host) else { return Ok(None) };
    let client = crate::mcp_oauth::download_client(redirects(), true)?;
    Ok(icon_of(&client, "https", &state.data_dir.join("site-icons"), &host).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn only_public_looking_names_are_asked() {
        assert_eq!(valid_host(" Mcp.Linear.App. ").as_deref(), Some("mcp.linear.app"));
        for bad in ["", "localhost", "intranet", "printer.local", "app.localhost", "10.0.0.1", "a..b", "-a.com", "a_b.com", "x.com/evil", "[::1]", "foo.internal"] {
            assert_eq!(valid_host(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_base_domain_keeps_a_country_second_level_name() {
        assert_eq!(base_domain("mcp.linear.app").as_deref(), Some("linear.app"));
        assert_eq!(base_domain("api.githubcopilot.com").as_deref(), Some("githubcopilot.com"));
        assert_eq!(base_domain("mcp.example.co.uk").as_deref(), Some("example.co.uk"));
        assert_eq!(base_domain("shop.example.com.tr").as_deref(), Some("example.com.tr"));
        assert_eq!(base_domain("linear.app"), None);
        assert_eq!(base_domain("example.co.uk"), None);
        assert_eq!(base_domain("127.0.0.1:8080"), None);
    }

    #[test]
    fn images_are_told_by_their_bytes() {
        assert_eq!(image_type(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(image_type(&[0, 0, 1, 0, 1, 0]), Some("image/x-icon"));
        assert_eq!(image_type(b"GIF89a.."), Some("image/gif"));
        assert_eq!(image_type(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        assert_eq!(image_type(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_type(b"  <svg xmlns='http://www.w3.org/2000/svg'/>"), Some("image/svg+xml"));
        assert_eq!(image_type(b"<?xml version='1.0'?><svg/>"), Some("image/svg+xml"));
        // a site that answers every path with its home page
        assert_eq!(image_type(b"<!doctype html><html><body>Not found</body></html>"), None);
        assert_eq!(image_type(b""), None);
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("clauderust-site-icon-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    /// A server on this machine answering `/favicon.ico` with `body` (status 200) or 404 when `None`; it counts requests.
    fn serve(body: Option<Vec<u8>>) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let h = hits.clone();
        std::thread::spawn(move || {
            for mut s in listener.incoming().flatten() {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                h.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let reply = match &body {
                    Some(b) => [format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", b.len()).into_bytes(), b.clone()].concat(),
                    None => b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_vec(),
                };
                let _ = s.write_all(&reply);
            }
        });
        (addr.to_string(), hits)
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    #[tokio::test]
    async fn an_icon_is_fetched_once_and_kept() {
        let png = b"\x89PNG\r\n\x1a\nfake".to_vec();
        let (host, hits) = serve(Some(png.clone()));
        let dir = temp("kept");
        let want = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png));
        assert_eq!(icon_of(&client(), "http", &dir, &host).await.as_deref(), Some(want.as_str()));
        assert_eq!(icon_of(&client(), "http", &dir, &host).await.as_deref(), Some(want.as_str()));
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1, "the second time from what was kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_page_or_nothing_is_no_icon_and_is_not_asked_again_soon() {
        let (host, hits) = serve(Some(b"<html>home</html>".to_vec()));
        let dir = temp("none");
        assert_eq!(icon_of(&client(), "http", &dir, &host).await, None);
        assert_eq!(icon_of(&client(), "http", &dir, &host).await, None);
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
        // a week later it is asked again
        assert_eq!(read_kept(&dir, &host, SystemTime::now() + RETRY_AFTER + Duration::from_secs(60)), None);
        let (missing, _) = serve(None);
        assert_eq!(icon_of(&client(), "http", &dir, &missing).await, None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
