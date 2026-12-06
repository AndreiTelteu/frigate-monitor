---
id: "032"
title: "Metrics + logging structurat"
status: "To Do"
depends_on: ["005", "022"]
owner: null
started_at: null
completed_at: null
phase: "6 — Polish"
estimate_days: 0.5
module: ops
---

# 032 · Metrics + logging structurat

## Obiectiv

Când ceva e lent, se vede unde: latență upstream, lag de sync, clienți SSE, erori. Logurile sunt JSON, cu correlation id, fără secrete.

## Context

`tracing` JSON, correlation id per request, endpoint `/metrics` opțional (Prometheus). A se citi `IMPLEMENTATION_PLAN.md` §8, §11.

## Criterii de acceptare

- [ ] Logging JSON cu `tracing`; correlation id per request propagat la apelurile Frigate.
- [ ] Redactare: JWT, parole, cookie `frigate_token` nu apar în loguri.
- [ ] `/metrics` (opțional, feature flag): latență request, latență upstream Frigate, lag de sync, clienți SSE, erori pe tip.
- [ ] Loguri pentru sync: rânduri upsert-uite, durată, cameră, eroare.
- [ ] Niveluri configurabile prin env (`RUST_LOG`).
- [ ] Test: redactare secrete; endpoint metrics răspunde cu format valid.

## Note de implementare

- Metricile nu includ ID-uri de eveniment sau conținut (cardinalitate mare / date personale).
- `/metrics` nu se expune public fără auth/rețea internă.
- Correlation id-ul se acceptă din header dacă există, altfel se generează.

## Verificare

```sh
cargo test -p frigate-monitor telemetry
curl -s http://localhost/metrics | head
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §8, §11
