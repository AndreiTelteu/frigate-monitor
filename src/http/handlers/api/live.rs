//! `GET /api/live/cameras`: the camera and go2rtc stream catalogue the Live grid opens.
//!
//! One go2rtc call feeds this endpoint, the `/live` page and the H.265 decision, so they can never
//! disagree about a stream. go2rtc reports a producer's media as `"<kind>, <direction>, <codec>"`
//! (e.g. `"video, recvonly, H264"`) and, once a consumer attaches, the negotiated codec in
//! `receivers[].codec.codec_name`. Both are parsed defensively: when a build omits them the codec
//! list stays empty and the client simply tries the stream — an invented codec would either hide a
//! working camera or show a false H.265 banner.
//!
//! `h265` is true only when *every* video codec any producer reports is H.265. A stream with a
//! transcoded H.264 producer (`ffmpeg:...#video=h264`) therefore stays playable, which is exactly
//! how the household's single camera restreams.

use std::collections::{BTreeMap, BTreeSet};

use laravel::prelude::*;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::frigate::{self, Go2rtcStream};
use crate::models::Camera;

/// The layout the page opens with. The client replaces it with the stored choice; a
/// settings-backed preference belongs to PBI 025.
pub const DEFAULT_LAYOUT: &str = "2x2";

/// MSE is the only mode this PBI ships. WebRTC stays an optional toggle (PBI 021) because it needs
/// port 8555 reachable and no TURN in v1.
pub const LATENCY_MODE: &str = "mse";

/// go2rtc suffix for the low-resolution variant Frigate records detections from.
const SUB_SUFFIXES: [&str; 3] = ["_sub", "_substream", "_detect"];

pub async fn index() -> laravel::Result<Response> {
    let catalogue = Catalogue::load().await?;

    Ok(Json(CamerasResponse {
        cameras: catalogue.cameras,
        streams: catalogue.streams,
        codecs: catalogue.codecs,
        latency_mode: LATENCY_MODE,
    })
    .with_header("cache-control", "private, max-age=10"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CamerasResponse {
    cameras: Vec<CameraOption>,
    streams: BTreeMap<String, CameraStreams>,
    codecs: BTreeMap<String, StreamCodecs>,
    latency_mode: &'static str,
}

/// Everything the Live view needs from Frigate, in one read.
pub struct Catalogue {
    pub cameras: Vec<CameraOption>,
    /// go2rtc stream per variant, keyed by camera name.
    pub streams: BTreeMap<String, CameraStreams>,
    /// Reported codecs, keyed by go2rtc stream name (the key `streams` points at).
    pub codecs: BTreeMap<String, StreamCodecs>,
    pub go2rtc: Go2rtcStatus,
}

impl Catalogue {
    pub async fn load() -> laravel::Result<Self> {
        let (reported, go2rtc) = reported_streams().await;

        let mut known: BTreeMap<String, Option<String>> = Camera::query()
            .filter(Camera::enabled.eq(true))
            .get()
            .await?
            .into_iter()
            .map(|camera| (camera.name, camera.friendly_name))
            .collect();

        for name in reported.keys().filter_map(|name| camera_of(name)) {
            known.entry(name.to_owned()).or_insert(None);
        }

        let names: BTreeSet<&str> = reported.keys().map(String::as_str).collect();
        let cameras: Vec<CameraOption> = known
            .iter()
            .map(|(name, friendly_name)| CameraOption {
                name: name.clone(),
                friendly_name: friendly_name.clone(),
            })
            .collect();

        let streams = cameras
            .iter()
            .map(|camera| (camera.name.clone(), camera_streams(&camera.name, &names)))
            .collect();

        let codecs = reported
            .into_iter()
            .map(|(name, stream)| (name, StreamCodecs::of(&stream)))
            .collect();

        Ok(Self {
            cameras,
            streams,
            codecs,
            go2rtc,
        })
    }
}

/// go2rtc's answer, or an empty catalogue plus the reason. A missing go2rtc must not fail the
/// page: the catalogue's cameras still render and each tile falls back to the snapshot.
async fn reported_streams() -> (BTreeMap<String, Go2rtcStream>, Go2rtcStatus) {
    let client = match frigate::shared() {
        Ok(client) => client,
        Err(error) => return (BTreeMap::new(), Go2rtcStatus::unavailable(error.to_string())),
    };

    match client.go2rtc_streams().await {
        Ok(streams) => (streams, Go2rtcStatus::ok()),
        Err(error) => (BTreeMap::new(), Go2rtcStatus::unavailable(error.to_string())),
    }
}

/// A go2rtc stream that is a variant of a camera, not a camera of its own.
fn camera_of(stream: &str) -> Option<&str> {
    if stream.is_empty() || stream.contains(':') {
        return None;
    }

    let base = SUB_SUFFIXES
        .iter()
        .find_map(|suffix| stream.strip_suffix(suffix))
        .unwrap_or(stream);

    (!base.is_empty()).then_some(base)
}

/// `main`/`sub` are go2rtc stream names, not camera names: the client appends whichever one the
/// viewer picked to `/live/mse/api/ws?src=`.
fn camera_streams(camera: &str, names: &BTreeSet<&str>) -> CameraStreams {
    let sub = SUB_SUFFIXES
        .iter()
        .map(|suffix| format!("{camera}{suffix}"))
        .find(|candidate| names.contains(candidate.as_str()));

    let explicit_main = format!("{camera}_main");
    let main = if names.contains(camera) {
        Some(camera.to_owned())
    } else {
        names.contains(explicit_main.as_str()).then_some(explicit_main)
    };

    // A camera the local catalogue knows but go2rtc does not restream yet still gets a tile that
    // tries the natural name and then falls back; when only a variant exists, `main` stays empty so
    // the client opens the stream that is actually there instead of a name nobody serves.
    let main = if main.is_none() && sub.is_none() {
        Some(camera.to_owned())
    } else {
        main
    };

    CameraStreams { main, sub }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraOption {
    name: String,
    friendly_name: Option<String>,
}

#[derive(Serialize)]
pub struct CameraStreams {
    main: Option<String>,
    sub: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCodecs {
    pub video: Vec<String>,
    pub audio: Vec<String>,
    pub h265: bool,
}

impl StreamCodecs {
    fn of(stream: &Go2rtcStream) -> Self {
        let mut codecs = Self::default();

        for producer in &stream.producers {
            for media in &producer.medias {
                codecs.add_media(media);
            }

            codecs.add_receivers(&producer.extra);
        }

        codecs.finish()
    }

    /// `"video, recvonly, H264"` — the third field is the codec, and it may carry a clock rate
    /// (`PCMU/8000`), so only the name before the slash is kept.
    fn add_media(&mut self, media: &str) {
        let mut parts = media.split(',').map(str::trim);
        let kind = parts.next().unwrap_or_default();
        let codec = parts.nth(1).unwrap_or_default();

        self.add(kind, codec);
    }

    fn add_receivers(&mut self, extra: &Map<String, Value>) {
        let Some(receivers) = extra.get("receivers").and_then(Value::as_array) else {
            return;
        };

        for receiver in receivers {
            let Some(codec) = receiver.get("codec") else {
                continue;
            };

            let kind = codec.get("codec_type").and_then(Value::as_str).unwrap_or_default();
            let name = codec.get("codec_name").and_then(Value::as_str).unwrap_or_default();

            self.add(kind, name);
        }
    }

    fn add(&mut self, kind: &str, codec: &str) {
        let codec = codec.split('/').next().unwrap_or_default().trim().to_ascii_lowercase();

        if codec.is_empty() || codec == "any" {
            return;
        }

        let target = match kind.to_ascii_lowercase().as_str() {
            "video" => &mut self.video,
            "audio" => &mut self.audio,
            _ => return,
        };

        if !target.contains(&codec) {
            target.push(codec);
        }
    }

    fn finish(mut self) -> Self {
        self.video.sort();
        self.audio.sort();
        self.h265 = !self.video.is_empty() && self.video.iter().all(|codec| is_h265(codec));

        self
    }
}

fn is_h265(codec: &str) -> bool {
    matches!(codec, "h265" | "hevc") || codec.starts_with("hvc1") || codec.starts_with("hev1")
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Go2rtcStatus {
    ok: bool,
    message: Option<String>,
}

impl Go2rtcStatus {
    fn ok() -> Self {
        Self {
            ok: true,
            message: None,
        }
    }

    fn unavailable(message: String) -> Self {
        Self {
            ok: false,
            message: Some(message),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frigate::Go2rtcProducer;

    fn producer(medias: &[&str]) -> Go2rtcProducer {
        Go2rtcProducer {
            medias: medias.iter().map(|media| (*media).to_owned()).collect(),
            ..Go2rtcProducer::default()
        }
    }

    fn stream(producers: Vec<Go2rtcProducer>) -> Go2rtcStream {
        Go2rtcStream {
            producers,
            ..Go2rtcStream::default()
        }
    }

    #[test]
    fn codecs_come_from_the_medias_field() {
        let codecs = StreamCodecs::of(&stream(vec![producer(&[
            "video, recvonly, H264",
            "audio, recvonly, PCMU/8000",
        ])]));

        assert_eq!(codecs.video, vec!["h264"]);
        assert_eq!(codecs.audio, vec!["pcmu"]);
        assert!(!codecs.h265);
    }

    #[test]
    fn h265_is_flagged_only_when_every_producer_reports_it() {
        let h265 = StreamCodecs::of(&stream(vec![producer(&["video, recvonly, H265"])]));
        assert!(h265.h265);

        let transcoded = StreamCodecs::of(&stream(vec![
            producer(&["video, recvonly, H265"]),
            producer(&["video, recvonly, H264"]),
        ]));
        assert!(!transcoded.h265);
        assert_eq!(transcoded.video, vec!["h264", "h265"]);
    }

    #[test]
    fn receivers_supply_the_codec_when_medias_is_absent() {
        let mut producer = producer(&[]);
        producer.extra.insert(
            "receivers".to_owned(),
            serde_json::json!([{ "codec": { "codec_name": "h264", "codec_type": "video" } }]),
        );

        let codecs = StreamCodecs::of(&stream(vec![producer]));

        assert_eq!(codecs.video, vec!["h264"]);
        assert!(!codecs.h265);
    }

    #[test]
    fn a_stream_without_codec_fields_reports_nothing() {
        let codecs = StreamCodecs::of(&stream(vec![producer(&[])]));

        assert!(codecs.video.is_empty());
        assert!(codecs.audio.is_empty());
        assert!(!codecs.h265);
    }

    #[test]
    fn variants_map_to_their_camera() {
        assert_eq!(camera_of("curte"), Some("curte"));
        assert_eq!(camera_of("curte_sub"), Some("curte"));
        assert_eq!(camera_of("curte_substream"), Some("curte"));
        assert_eq!(camera_of("ffmpeg:curte"), None);
        assert_eq!(camera_of(""), None);
    }

    #[test]
    fn cameras_offer_the_streams_go2rtc_actually_has() {
        let names: BTreeSet<&str> = ["curte", "garden_sub"].into_iter().collect();

        let curte = camera_streams("curte", &names);
        assert_eq!(curte.main.as_deref(), Some("curte"));
        assert_eq!(curte.sub, None);

        // Only a variant exists: the client must open it rather than a main nobody serves.
        let garden = camera_streams("garden", &names);
        assert_eq!(garden.main, None);
        assert_eq!(garden.sub.as_deref(), Some("garden_sub"));

        // No go2rtc stream at all: still attempt the camera's natural name.
        let attic = camera_streams("attic", &names);
        assert_eq!(attic.main.as_deref(), Some("attic"));
        assert_eq!(attic.sub, None);
    }
}
