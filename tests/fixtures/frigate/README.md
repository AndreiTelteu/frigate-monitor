# Frigate fixture provenance

Captured 2026-12-07 from the live Frigate `0.18.4-e078001` at `http://cogealac.nvr:5000`
(one camera, `curte`; authentication disabled). Files are verbatim response bodies, not
hand-written samples.

| File | URL |
|---|---|
| `version.txt` | `GET http://cogealac.nvr:5000/api/version` (body: `0.18.4-e078001`, `text/plain`) |
| `events-list.json` | `GET http://cogealac.nvr:5000/api/events?limit=5&sort=date_desc` |
| `event.json` | `GET http://cogealac.nvr:5000/api/events/1796379544.703305-lsyqwz` |
| `vod-mapping.json` | `GET http://cogealac.nvr:5000/api/vod/curte/start/1796379480/end/1796379660` |
| `config.json` | `GET http://cogealac.nvr:5000/api/config` (full 19 KB capture; Frigate already redacts credentials as `*:*` / `__FRIGATE_SAVED_CREDENTIAL__`) |
| `go2rtc-streams.json` | `GET http://cogealac.nvr:5000/api/go2rtc/streams` |
| `coverage-404.json` | `GET http://cogealac.nvr:5000/api/curte/recordings/coverage?after=1796379480&before=1796379660&timelines=true` (status 404 — see below) |
| `recordings-1796379480-1796379660.json` | `GET http://cogealac.nvr:5000/api/curte/recordings?after=1796379480&before=1796379660` (19 segments; the timeline source on this build) |
| `vod-range-1796379480-1796379660-master.m3u8` | `GET http://cogealac.nvr:5000/vod/curte/start/1796379480/end/1796379660/master.m3u8` |
| `vod-range-1796379480-1796379660-index-v1.m3u8` | `GET http://cogealac.nvr:5000/vod/curte/start/1796379480/end/1796379660/index-v1.m3u8` (18 `#EXTINF`; the real manifest behind the range) |
| `vod-event-1796379544.703305-lsyqwz-master.m3u8` | `GET http://cogealac.nvr:5000/vod/event/1796379544.703305-lsyqwz/master.m3u8?padding=5` |
| `vod-event-1796379544.703305-lsyqwz-index-v1.m3u8` | `GET http://cogealac.nvr:5000/vod/event/1796379544.703305-lsyqwz/index-v1.m3u8?padding=5` (one `#EXTINF:15.623` for an event of 14.261 s — a 1.362 s keyframe lead-in) |

(All new files captured on the same visit, 2026-12-07.)

## Coverage, unavailable and the VOD JSON mapping

- The coverage route is documented for 0.18 but this build answers `404` and omits it from
  `/api/openapi.json`. `coverage-404.json` is the real error body, and
  `tests/frigate_client.rs::coverage_404_degrades_to_unsupported_and_is_probed_once` covers
  the degradation path. No synthetic coverage payload is stored here.
- `/api/recordings/unavailable` answers `500` on this build, so gaps are derived from segment
  discontinuities (docs §4.3).
- `/api/vod/{camera}/start/{s}/end/{e}` (the JSON mapping) answers `400`, so the duration list
  used for the timeline comes from the `#EXTINF` lines of the media playlist
  (`tests/player.rs` and `resources/js/lib/vod.test.ts` prove the durations agree).
- `recordings-1796379480-1796379660.json` has 19 segments while the range playlist has 18
  `#EXTINF` entries: nginx-vod merged the partial first file with the second one. The derivation
  splits that first entry again (1.665 s + 10.322 s); `Σ` of both is exactly 181.139 s.
