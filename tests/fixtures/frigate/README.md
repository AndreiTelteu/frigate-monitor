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

## Missing coverage fixture

The coverage route is documented for 0.18 but this build answers `404` and omits it from
`/api/openapi.json`. `coverage-404.json` is the real error body, and
`tests/frigate_client.rs::coverage_404_degrades_to_unsupported_and_is_probed_once` covers
the degradation path. No synthetic coverage payload is stored here.
