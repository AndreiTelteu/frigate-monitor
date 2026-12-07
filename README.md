# Frigate Monitor

A review interface for a [Frigate](https://frigate.video) NVR, built as a daily-use tool: event grid, local search, per-day timeline, an HLS player that jumps from one event to the next without reloading, and a live grid over MSE.

It is not a copy of the Frigate UI. Frigate detects and records; this app asks "what happened, and I want to see exactly that", in as few clicks as possible.

![Event grid](docs/screenshots/events-desktop.png?v=2)

> All screenshots have the video areas and thumbnails **intentionally blurred**: the repo is public, and behind them is a real family's yard.

## What it does

- **Review grid** with filters kept in the URL — camera, label, zone, time range, score, clip, state, free-text search. A shared link reproduces exactly what you were looking at.
- **Local search** over a PostgreSQL read model: `tsvector` for full-text and `pg_trgm` as a typo fallback, plus diacritics normalized in the DB.
- **Per-day timeline** showing what was recorded, where the gaps are and where events fall; day → hour zoom.
- **Review player** with a single HLS manifest per continuous interval. "Next event" is a `currentTime` assignment, not a player reload.
- **Live** through go2rtc MSE, lazy per tile, with a snapshot fallback when the stream doesn't start.
- **Sync worker** that keeps the read model current (backfill, incremental, reconciliation), with leadership via an advisory lock and clean degradation without Redis.
- **Auth** with a single session; the Frigate token lives exclusively in an HttpOnly cookie, never in JavaScript.
- **RO/EN**, with Romanian as the default and correct pluralization through `Intl.PluralRules`.

## Screenshots

### Desktop

| | |
|---|---|
| ![Event detail](docs/screenshots/event-detail-desktop.png?v=2) | ![Timeline](docs/screenshots/timeline-desktop.png?v=2) |
| **Event detail** — player, playback modes, scrubber with preview, metadata, notes and tags | **Timeline** — what is recorded, gaps, markers colored by label |
| ![Live](docs/screenshots/live-desktop.png?v=2) | ![Settings](docs/screenshots/settings-desktop.png?v=2) |
| **Live** — MSE through the proxy, a single audio track, lazy tiles | **Settings** — server, cameras, preferences, retention, manual sync |

### Mobile

<p>
  <img src="docs/screenshots/events-mobile.png?v=2" alt="Event grid on mobile" width="300">
  <img src="docs/screenshots/event-detail-mobile.png?v=2" alt="Event detail on mobile" width="300">
</p>

On a phone the filters start collapsed — the first screen shows events, not the filter form.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Rust + [laravel-rust](https://laravel.com/rust) 0.1.6 (Axum + Tokio) | request handling, auth, migrations, queue |
| Frontend | [SolidJS](https://www.solidjs.com) + Inertia v3 + TypeScript + Tailwind v4 | fine-grained reactivity without a virtual DOM, server-driven pages |
| Data | PostgreSQL 16 | read model with JSONB, FTS and partial indexes |
| Cache | Redis 7 (optional) | 10 s timelines; the app also works without it |
| Media | nginx as a same-origin `/frigate/` proxy | HLS, thumbnails and WSS go straight from Frigate, without passing through Rust |

## Quick start (development)

Requires Rust, Node 22+, PostgreSQL 16 and (optionally) Redis.

```sh
cp .env.example .env          # fill in FRIGATE_URL and DATABASE_URL
cargo run -- migrate
npm ci && npm run build
cargo run                     # http://127.0.0.1:8000
```

HLS and live need the nginx proxy: see [`deploy/README.md`](deploy/README.md) §7, which also explains why media doesn't go through Rust.

## Deploy

The production stack is a separate compose file that joins the Frigate network — Frigate itself is left untouched.

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
```

For a host reachable only over a VPN (TLS terminated by an external reverse proxy or by Netbird), also add [`deploy/docker-compose.vpn.yml`](deploy/docker-compose.vpn.yml).

The production instance is on the **Netbird** network: `https://nvr-cogealac.dn.onlinedigital.ro` → `100.116.148.12:8088`.

- [`deploy/bootstrap.sh`](deploy/bootstrap.sh) — first deploy, idempotent: generated `.env`, build, migrations, first account.
- [`deploy/update.sh`](deploy/update.sh) — meant for cron: does nothing if upstream has no new commit; otherwise rebuilds, migrates and **rolls back automatically** if the app doesn't become healthy.
- [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md) — install, upgrade, backup/restore, troubleshooting at 2 a.m.

## How it's built

A few decisions that show in the code:

- **A single origin.** The browser only talks to the app; nginx proxies `/frigate/` path-preserving to Frigate. HLS, thumbnails and WSS arrive directly, with `sendfile` and native `Range`, without a userspace buffer.
- **A local read model, not an API proxy.** Events are synced into PostgreSQL so filtering, search and pagination are indexed locally. Frigate paginates only with `offset` and has no text search.
- **Interval, not event.** Nearby events merge into continuous intervals (4 s padding, gap ≤ 20 s), each with an HLS manifest. "Next event" becomes a seek.
- **A single writer.** The sync takes a `pg_try_advisory_lock` on a private connection; Redis is not on the critical path.
- **The server stays the source of truth.** `firstPage` comes from the DB using the same query-string parser as the JSON API, and the optimistic UI reconciles with the server response.

Architecture docs are in [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md), the API reference measured on Frigate 0.18.4 in [`docs/frigate-api.md`](docs/frigate-api.md), and the history of the 33 PBIs (including what was deviated from and why) in [`pbis/`](pbis/).

## Tests

```sh
cargo test          # 212 tests: Frigate client on wiremock, schema, sync, auth, API, SSE
npm run types:check
npx vitest run      # 370 tests
npm run build
```

## Known limitations

Stated honestly, because each is recorded in the evidence of its PBI:

- **The timeline is slow on a cold load** (~10 s for a day): the 2 h windows are derived sequentially. The next step is to parallelize them.
- **The feed ETag changes on every sync cycle**, because the 60 s overlap re-upserts the most recent event.
- **Retention is a stored preference**, not an enforced cleanup; deleting old metadata is not implemented.
- **MQTT is not used**: sync is by polling every 15 s, so an event can appear up to 15 s late. Frigate already publishes on `frigate/events`, so this is a natural improvement.
- **No Playwright in the repo**: browser checks exist, but were run manually, not in CI.
- **`trust_proxies` is not configured**: behind a reverse proxy, the login rate limit sees the proxy's IP, not the client's.
- Some Frigate 0.18 features don't exist on the current build (`/recordings/coverage`, the pinned `main` route); the app detects them and degrades, and [`docs/frigate-api.md`](docs/frigate-api.md) documents exactly what the server answers.

## License

MIT — see [`LICENSE.md`](LICENSE.md).
