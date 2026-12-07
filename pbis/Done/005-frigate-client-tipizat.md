---
id: "005"
title: "FrigateClient tipizat (reqwest, retry, erori)"
status: "Done"
depends_on: ["001"]
owner: "client-005"
started_at: "2026-12-07T02:02:37.472Z"
completed_at: "2026-12-07T02:20:52.284Z"
phase: "1 — Fundație"
estimate_days: 1
module: frigate-client
---

# 005 · FrigateClient tipizat (reqwest, retry, erori)

## Obiectiv

Un singur punct de acces către Frigate 0.18: client HTTP pooled, timeout-uri, retry controlat, erori tipizate și modele serde pentru rutele folosite. Restul aplicației nu mai face `reqwest` direct.

## Context

Frigate poate fi lent sau temporar indisponibil; erorile trebuie să fie explicite, nu panic. Răspunsurile de listă întorc doar coloane selectate, iar câmpuri necunoscute trebuie păstrate. A se citi `IMPLEMENTATION_PLAN.md` §8.1, §10.1 și `docs/frigate-api.md` §1–§6.

## Criterii de acceptare

- [x] `reqwest::Client` partajat: `timeout(connect 3s, total 15s)`, pool keep-alive.
- [x] Retry 2× pe 5xx/timeout cu jitter și backoff; **fără** retry pe 4xx (mai puțin 401, tratat de auth).
- [x] Enum de erori: `Unauthorized`, `Forbidden`, `NotFound`, `Upstream(status)`, `Timeout`, `Decode`, `Network`; implementează `std::error::Error`.
- [x] Modele serde: `Event`, `EventList`, `EventContext`, `Coverage`, `TimelineClip`, `VodMapping`, `FrigateConfig`, `Version`, `Go2rtcStream`.
- [x] Câmpuri necunoscute păstrate (passthrough) — `#[serde(flatten)] extra: Map<String, Value>` unde contează.
- [x] Injecție auth: header/cookie configurabil, fără token în loguri.
- [x] Metode: `version()`, `events(params)`, `event(id)`, `event_context`, `coverage(camera, after, before, timelines)`, `vod_mapping(camera, start, end)`, `config()`, `go2rtc_streams()`.
- [x] Teste wiremock: listă OK, 401, 404, 500, timeout, JSON malformat.
- [x] Fixtures JSON reale (Frigate 0.18) în `tests/fixtures/frigate/`: listă, detaliu, coverage, vod mapping.

## Note de implementare

- `include_thumbnails` este deprecat și nu se trimite.
- Sortarea și parametrii se validează înainte de request; clientul nu inventează default-uri ascunse.
- Timeout-ul de citire pentru coverage poate fi mai mare decât cel general dacă e nevoie; se documentează.

## Verificare

```sh
cargo test -p frigate-monitor frigate_client
cargo clippy -- -D warnings
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test frigate_client` (**18 passed**) · `cargo test` (8 lib + 1 api + 18 client + 1 welcome, 0 failed) · `cargo build --release` (0) · `npm run types:check` (0). Rulare reală: aplicația release pe `:8091` → `GET /` **200**, `component=Events/Index`, **10 evenimente**, `error=null`, `videoSrc=http://cogealac.nvr:5000/vod/event/1796379544.703305-lsyqwz/master.m3u8`; `GET /about` **200**. Detalii în `pbis/evidence/005.json`.
- **Rezultat:** `src/frigate/` conține clientul tipizat: `client.rs` (un `reqwest::Client` pooled cu connect 3 s / total 15 s, keep-alive, retry 2× doar pe 5xx și timeout cu backoff exponențial + jitter, auth injectabilă prin Bearer sau `Cookie`, headere marcate `set_sensitive`, `Debug` redactat), `models.rs` (modele serde pentru rutele folosite, cu `#[serde(flatten)] extra` unde câmpurile necunoscute contează) și `error.rs` (`Unauthorized`, `Forbidden`, `NotFound`, `Upstream(status)`, `Timeout`, `Decode`, `Network`, `Invalid`, cu `is_transient()`). Niciun `reqwest` direct în afara modulului: handler-ul spike-ului folosește `frigate::shared()`. Fixtures-urile sunt capturi reale de pe NVR (`tests/fixtures/frigate/`, cu proveniență documentată per fișier).
- **Limitări:** (1) `GET /api/{camera}/recordings/coverage?timelines=true` lipsește pe 0.18.4 (404, absent și din `/api/openapi.json`), deci `coverage()` sondează o dată și întoarce `Ok(None)` + `supports_coverage()`, fără HTTP la apelurile următoare; derivarea din segmente rămâne pentru 014. Nu s-a inventat un fixture de coverage — s-a testat exact calea de degradare (`coverage-404.json` e corpul real de eroare). (2) 0.18.4 nu are rută de event-context; `event_context()` compune client-side `GET /api/events/{id}` + două interogări de un rând (`sort=date_desc/asc`, `before`/`after` strict). (3) Comanda din secțiunea „Verificare" a PBI-ului (`cargo test -p frigate-monitor frigate_client`) filtrează după *numele testului*, nu al binarului, deci rulează 0 teste și iese cu 0 — proba reală e `cargo test --test frigate_client`. (4) Clientul e ținut într-un `OnceLock` de proces (`frigate::shared()`), pentru că `src/app.rs` era în afara scopului; un container cu singleton real vine în 022. (5) `config.json` e captura completă (~19 KB) și conține adrese din LAN (credențialele sunt deja redactate de Frigate) — de curățat dacă repo-ul devine public.

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.1, §10.1
- `docs/frigate-api.md` §1–§6
