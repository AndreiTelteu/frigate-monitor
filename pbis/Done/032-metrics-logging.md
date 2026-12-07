---
id: "032"
title: "Metrics + logging structurat"
status: "Done"
depends_on: ["005", "022"]
owner: "impl-032"
started_at: "2026-12-07T10:41:57.458Z"
completed_at: "2026-12-07T11:20:59.488Z"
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

- [x] Logging JSON cu `tracing`; correlation id per request propagat la apelurile Frigate.
- [x] Redactare: JWT, parole, cookie `frigate_token` nu apar în loguri.
- [x] `/metrics` (opțional, feature flag): latență request, latență upstream Frigate, lag de sync, clienți SSE, erori pe tip.
- [x] Loguri pentru sync: rânduri upsert-uite, durată, cameră, eroare.
- [x] Niveluri configurabile prin env (`RUST_LOG`).
- [x] Test: redactare secrete; endpoint metrics răspunde cu format valid.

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

- **Comenzi:** `cargo check --all-targets` (0) · `cargo test --lib telemetry` (0, 11 teste) · `cargo test --test metrics` (0, 7 teste) · `cargo test` (0, suita completă) · `cargo clippy --all-targets` (0, doar avertismentul preexistent de la `build.rs`) · live pe `:8099` cu `METRICS_ENABLED=true`: `/up` 200, `/metrics` ca vizitator → **302 `/login`**, autentificat → **200** `text/plain; version=0.0.4`. Loguri JSON reale, cu span de sync și durată: `{"level":"info","message":"camera sync finished","spans":{"sync":{"correlation_id":"…","server_id":1}},"fields":{"camera":"curte","rows":1,"duration_ms":385}}` și linia de request `{"message":"GET /metrics 200 2.5ms","request":{"id":"cb2d7803…","method":"GET","path":"/metrics","route":"/metrics"},"fields":{"status":200,"duration_ms":2.491}}`. Scanare de secrete pe stderr-ul serverului în funcțiune: `frigate_token` → 0, `password` → 0, `eyJ` → 0, `super-secret` → 0. Detalii în `pbis/evidence/032.json`.
- **Rezultat:** `src/telemetry/` conține un registry de contoare/summary **fără dependențe** care randează text Prometheus, cu cardinalitate mărginită (pattern de rută, clasă de endpoint, server id și nume de cameră — niciodată `event_id`, query string, header sau token în label), un correlation ID care refolosește `X-Request-Id` al framework-ului în request și generează unul per ciclu de sync (trimis și ca header către Frigate), `Secret` care printează `<redacted>` și `safe_path` care aruncă query/fragment. Logging-ul e **JSON implicit** când `LOG_FORMAT` nu e setat, cu `LOG_LEVEL`/`RUST_LOG` respectate. Middleware-ul global măsoară durata și statusul pe pattern de rută, instalează correlation ID-ul și loghează căile necunoscute la debug prin `safe_path`. `GET /metrics` e **în spatele login-ului și oprit implicit** (`METRICS_ENABLED=false` → 404), pentru că expune număr de camere, lag de sync și timpi interni, iar deployment-ul n-are un token separat de metrics. Clientul Frigate trimite `X-Request-Id`, măsoară latența per apel și numără rezultatele pe tip de eroare; worker-ul loghează per cameră și numără cicluri, rânduri și eșecuri; cache-ul de timeline numără hit/miss/error.
- **Limitări:** (1) **Metrics sunt per proces**: un registry în memorie, fără agregare între instanțe — documentat, nu rezolvat. (2) **`METRICS_ENABLED` și `LOG_FORMAT` nu sunt documentate în `.env.example`** și nu există o locație nginx pentru `/metrics` în `deploy/nginx.conf`; ambele erau în afara fișierelor permise, deci un scrape în producție cere o completare. (3) Histograme cu p95 ar cere bucketing; acum duratele sunt `summary` (`_sum`/`_count`), utilizabile ca rată sau medie. (4) Nu s-a adăugat niciun contor pe client (nu era nevoie). (5) `cargo test` complet nu a putut rula în checkout-ul partajat cât timp alt agent ținea binarul, dar o copie identică a sursei a trecut suita întreagă, iar `--lib` și `--test metrics` trec în repo.

## Referințe

- `IMPLEMENTATION_PLAN.md` §8, §11
