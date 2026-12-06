---
id: "005"
title: "FrigateClient tipizat (reqwest, retry, erori)"
status: "To Do"
depends_on: ["001"]
owner: null
started_at: null
completed_at: null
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

- [ ] `reqwest::Client` partajat: `timeout(connect 3s, total 15s)`, pool keep-alive.
- [ ] Retry 2× pe 5xx/timeout cu jitter și backoff; **fără** retry pe 4xx (mai puțin 401, tratat de auth).
- [ ] Enum de erori: `Unauthorized`, `Forbidden`, `NotFound`, `Upstream(status)`, `Timeout`, `Decode`, `Network`; implementează `std::error::Error`.
- [ ] Modele serde: `Event`, `EventList`, `EventContext`, `Coverage`, `TimelineClip`, `VodMapping`, `FrigateConfig`, `Version`, `Go2rtcStream`.
- [ ] Câmpuri necunoscute păstrate (passthrough) — `#[serde(flatten)] extra: Map<String, Value>` unde contează.
- [ ] Injecție auth: header/cookie configurabil, fără token în loguri.
- [ ] Metode: `version()`, `events(params)`, `event(id)`, `event_context`, `coverage(camera, after, before, timelines)`, `vod_mapping(camera, start, end)`, `config()`, `go2rtc_streams()`.
- [ ] Teste wiremock: listă OK, 401, 404, 500, timeout, JSON malformat.
- [ ] Fixtures JSON reale (Frigate 0.18) în `tests/fixtures/frigate/`: listă, detaliu, coverage, vod mapping.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.1, §10.1
- `docs/frigate-api.md` §1–§6
