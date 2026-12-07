//! HLS playlist parsing and the media URL builders.
//!
//! Playlists live at the root `/vod/` on Frigate; the browser reads them through the
//! `/frigate/vod/...` proxy, never through `/api/vod/...` (that route only serves the nginx-vod
//! JSON mapping, which this build answers 400 for). Every URL this module builds is a proxy path:
//! the server is the only place that knows the upstream base URL.

use crate::frigate::Error;

/// Which stream a range manifest is pinned to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    /// `/vod/{camera}/main/start/...` — one codec, no discontinuity. Not every build exposes it.
    Main,
    /// `/vod/{camera}/start/...` — nginx-vod picks `main`/`sub` per clip.
    Auto,
}

impl Stream {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Auto => "auto",
        }
    }
}

/// The browser-facing HLS URL for a camera range.
pub fn range_hls_url(camera: &str, from: f64, to: f64, stream: Stream) -> Result<String, Error> {
    let (camera, from, to) = range_parts(camera, from, to)?;
    let path = range_path(camera, from, to, stream);

    Ok(proxy(&path))
}

/// The browser-facing HLS URL for one event.
pub fn event_hls_url(event_id: &str) -> Result<String, Error> {
    Ok(proxy(&event_path(event_id)?))
}

/// The progressive MP4 download/debug URL for one event. Never used for playback.
pub fn event_clip_url(event_id: &str) -> Result<String, Error> {
    Ok(proxy(&format!(
        "/api/events/{}/clip.mp4?padding=3",
        segment(event_id, "event id")?
    )))
}

/// The event thumbnail, used as the player poster.
pub fn event_poster_url(event_id: &str) -> Result<String, Error> {
    Ok(proxy(&format!(
        "/api/events/{}/thumbnail.webp",
        segment(event_id, "event id")?
    )))
}

/// The event snapshot at its detected frame.
pub fn event_snapshot_url(event_id: &str) -> Result<String, Error> {
    Ok(proxy(&format!(
        "/api/events/{}/snapshot.jpg",
        segment(event_id, "event id")?
    )))
}

/// Prefixes a Frigate path with the reverse-proxy mount.
pub fn proxy(path: &str) -> String {
    format!("/frigate{path}")
}

/// Upstream path of a camera range master playlist.
pub fn range_path(camera: &str, from: f64, to: f64, stream: Stream) -> String {
    let pinned = match stream {
        Stream::Main => "/main",
        Stream::Auto => "",
    };

    format!(
        "/vod/{camera}{pinned}/start/{}/end/{}/master.m3u8",
        number(from),
        number(to)
    )
}

/// Upstream path of an event master playlist. The `padding` query is what the Frigate UI uses.
pub fn event_path(event_id: &str) -> Result<String, Error> {
    Ok(format!(
        "/vod/event/{}/master.m3u8?padding=5",
        segment(event_id, "event id")?
    ))
}

/// The variant playlist named by a master playlist, if any.
pub fn parse_variant(master: &str) -> Option<String> {
    let mut lines = master.lines();
    let mut next_is_variant = false;

    for line in lines.by_ref() {
        let line = line.trim();

        if line.starts_with("#EXT-X-STREAM-INF") {
            next_is_variant = true;
            continue;
        }

        if next_is_variant && !line.is_empty() && !line.starts_with('#') {
            return Some(line.to_owned());
        }
    }

    None
}

/// Resolves a variant URI against the master playlist path, keeping any query string.
pub fn resolve_variant(master_path: &str, variant: &str) -> String {
    if variant.starts_with('/') {
        return variant.to_owned();
    }

    let path = master_path.split('?').next().unwrap_or(master_path);
    let directory = path.rsplit_once('/').map_or("", |(directory, _)| directory);

    format!("{directory}/{variant}")
}

/// Media durations in milliseconds, in playlist order. `#EXTINF` values are seconds.
pub fn parse_durations(playlist: &str) -> Vec<f64> {
    playlist
        .lines()
        .filter_map(|line| {
            let value = line.trim().strip_prefix("#EXTINF:")?;
            let seconds = value.split(',').next()?.trim().parse::<f64>().ok()?;

            (seconds.is_finite() && seconds > 0.0).then(|| (seconds * 1000.0).round())
        })
        .collect()
}

/// Formats a timestamp for a URL the way Frigate's own router expects it (no exponent).
pub fn number(value: f64) -> String {
    let text = value.to_string();

    if text.contains(['e', 'E']) {
        format!("{value:.6}")
    } else {
        text
    }
}

/// Camera and event identifiers are path segments; anything else would let a caller rewrite the
/// upstream path.
pub fn segment<'a>(value: &'a str, what: &str) -> Result<&'a str, Error> {
    let valid = !value.is_empty()
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'));

    if !valid {
        return Err(Error::Invalid(format!(
            "{what} may only contain ASCII letters, digits, '-', '_' and '.', got {value:?}"
        )));
    }

    Ok(value)
}

fn range_parts(camera: &str, from: f64, to: f64) -> Result<(&str, f64, f64), Error> {
    let camera = segment(camera, "camera")?;

    if !from.is_finite() || !to.is_finite() || from >= to {
        return Err(Error::Invalid(format!(
            "the range must be finite with from < to, got {from}..{to}"
        )));
    }

    Ok((camera, from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MASTER: &str = "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n\n\
#EXT-X-STREAM-INF:BANDWIDTH=6618336,RESOLUTION=1920x1080\nindex-v1.m3u8\n";

    const MEDIA: &str = "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:12\n\
#EXT-X-MAP:URI=\"init-v1-x3.mp4\"\n#EXTINF:11.987,\nseg-1-v1-x3.m4s\n\
#EXTINF:10.155,\nseg-2-v1-x3.m4s\n#EXTINF:9.000,\nseg-3-v1-x3.m4s\n#EXT-X-ENDLIST\n";

    #[test]
    fn urls_always_go_through_the_frigate_proxy() {
        assert_eq!(
            range_hls_url("curte", 1796379480.0, 1796379660.0, Stream::Auto).unwrap(),
            "/frigate/vod/curte/start/1796379480/end/1796379660/master.m3u8"
        );
        assert_eq!(
            range_hls_url("curte", 1796379480.0, 1796379660.0, Stream::Main).unwrap(),
            "/frigate/vod/curte/main/start/1796379480/end/1796379660/master.m3u8"
        );
        assert_eq!(
            event_hls_url("1796379544.703305-lsyqwz").unwrap(),
            "/frigate/vod/event/1796379544.703305-lsyqwz/master.m3u8?padding=5"
        );
        assert_eq!(
            event_clip_url("1796379544.703305-lsyqwz").unwrap(),
            "/frigate/api/events/1796379544.703305-lsyqwz/clip.mp4?padding=3"
        );
        assert_eq!(
            event_poster_url("1796379544.703305-lsyqwz").unwrap(),
            "/frigate/api/events/1796379544.703305-lsyqwz/thumbnail.webp"
        );
        assert_eq!(
            event_snapshot_url("1796379544.703305-lsyqwz").unwrap(),
            "/frigate/api/events/1796379544.703305-lsyqwz/snapshot.jpg"
        );

        for url in [
            event_hls_url("x").unwrap(),
            event_clip_url("x").unwrap(),
            range_hls_url("curte", 1.0, 2.0, Stream::Auto).unwrap(),
        ] {
            assert!(
                url.starts_with("/frigate/vod/") || url.starts_with("/frigate/api/"),
                "{url}"
            );
            assert!(!url.contains("/api/vod/"), "{url}");
        }
    }

    #[test]
    fn path_segments_reject_traversal() {
        assert!(segment("curte", "camera").is_ok());
        assert!(segment("1796379544.703305-lsyqwz", "event id").is_ok());
        assert!(segment("../config", "camera").is_err());
        assert!(segment("a/b", "camera").is_err());
        assert!(segment("", "camera").is_err());
        assert!(range_hls_url("a/b", 1.0, 2.0, Stream::Auto).is_err());
        assert!(range_hls_url("curte", 2.0, 2.0, Stream::Auto).is_err());
    }

    #[test]
    fn a_master_playlist_names_its_variant_and_the_media_lists_durations() {
        assert_eq!(parse_variant(MASTER), Some("index-v1.m3u8".to_owned()));
        assert_eq!(
            resolve_variant("/vod/event/id/master.m3u8?padding=5", "index-v1.m3u8?padding=5"),
            "/vod/event/id/index-v1.m3u8?padding=5"
        );
        assert_eq!(
            resolve_variant("/vod/curte/start/1/end/2/master.m3u8", "index-v1.m3u8"),
            "/vod/curte/start/1/end/2/index-v1.m3u8"
        );
        assert_eq!(parse_variant(MEDIA), None);
        assert_eq!(parse_durations(MEDIA), vec![11_987.0, 10_155.0, 9_000.0]);
        assert_eq!(
            parse_durations("#EXTINF:0,\n#EXTINF:not-a-number,\n"),
            Vec::<f64>::new()
        );
    }

    #[test]
    fn numbers_never_use_exponent_notation() {
        for value in [1_796_379_480.0, 1e21, 1e-7] {
            let text = number(value);
            assert!(!text.contains(['e', 'E']), "{value} became {text}");
            assert!(text.parse::<f64>().is_ok(), "{text} is not a number");
        }

        assert_eq!(number(1_796_379_480.0), "1796379480");
    }
}
