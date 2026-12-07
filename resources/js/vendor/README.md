# Vendored: go2rtc `video-rtc.js`

| | |
| --- | --- |
| Source | <https://github.com/AlexxIT/go2rtc/blob/master/www/video-rtc.js> |
| Version | VideoRTC **v1.6.0** (version banner at the top of the file) |
| Fetched | 2026-12-07 |
| SHA-256 | `3fc4141c0a1540f02b13c9d3a23619ca3886a6d3f021ac8d7454f118796e88fa` |
| License | MIT (go2rtc) |

The file is copied byte-for-byte and never edited here. It is an ES module that exports the
`VideoRTC` custom element class; it does **not** call `customElements.define`, so the app registers
`<video-rtc>` itself.

## How the app uses it

`resources/js/pages/Live/player.ts` is the only importer. It registers the element, sets
`mode = 'mse'`, `media = 'video,audio'`, `visibilityCheck = true` and the WebSocket URL, and
exposes a small `LivePlayer` interface (`video`, `setAudioEnabled`, `destroy`) to the Solid grid.
`video-rtc.d.ts` types just that surface.

Swapping in a newer `video-rtc.js` (or a different MSE client) is a two-file change: replace this
file, then adjust `player.ts` (and the declaration if the surface moved). No page or hook imports
the vendor module directly.

## Why this one

go2rtc's client already implements the MSE handshake (`{"type":"mse","value":<supported codecs>}`,
then fMP4 fragments over the same WebSocket), live seekable ranges, buffer trimming and reconnect
on close, and it is the exact client Frigate's own UI ships against these endpoints. Re-implementing
it would mean owning a media pipeline for no gain.
