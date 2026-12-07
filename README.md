# Frigate Monitor

Interfață de revizuire pentru un NVR [Frigate](https://frigate.video), construită ca un tool zilnic: grid de evenimente, căutare locală, timeline pe zi, player HLS care sare dintr-un eveniment în altul fără reload și grilă live prin MSE.

Nu este o copie a UI-ului Frigate. Frigate detectează și înregistrează; aplicația asta pune întrebarea „ce s-a întâmplat și vreau să văd exact acolo", cu cât mai puține click-uri.

![Grid de evenimente](docs/screenshots/events-desktop.png)

> Toate capturile au zonele video și thumbnail-urile **intenționat estompate**: repo-ul e public, iar în spatele lor e curtea unei case reale.

## Ce face

- **Grid de revizuire** cu filtre în URL — cameră, etichetă, zonă, interval, scor, clip, stare, căutare liberă. Un link partajat reproduce exact ce vedeai tu.
- **Căutare locală** peste un read model PostgreSQL: `tsvector` pentru full-text și `pg_trgm` ca fallback pentru typo-uri, plus diacritice normalizate în DB.
- **Timeline pe zi** cu ce a fost înregistrat, unde sunt găurile și unde cad evenimentele; zoom zi → oră.
- **Player de revizuire** cu un singur manifest HLS per interval continuu. „Următorul eveniment" e o asignare de `currentTime`, nu o reîncărcare de player.
- **Live** prin go2rtc MSE, lazy per tile, cu fallback pe snapshot când stream-ul nu pornește.
- **Sync worker** care ține read model-ul la zi (backfill, incremental, reconciliere), cu leadership prin advisory lock și degradare curată fără Redis.
- **Auth** cu o singură sesiune; token-ul Frigate stă exclusiv într-un cookie HttpOnly, niciodată în JavaScript.
- **RO/EN**, cu româna implicită și pluralizare corectă prin `Intl.PluralRules`.

## Capturi

### Desktop

| | |
|---|---|
| ![Detaliu eveniment](docs/screenshots/event-detail-desktop.png) | ![Cronologie](docs/screenshots/timeline-desktop.png) |
| **Detaliu eveniment** — player, moduri de redare, scrubber cu preview, metadate, note și tag-uri | **Cronologie** — ce e înregistrat, găuri, marcaje colorate după etichetă |
| ![Live](docs/screenshots/live-desktop.png) | ![Setări](docs/screenshots/settings-desktop.png) |
| **Live** — MSE prin proxy, o singură pistă audio, tile-uri leneșe | **Setări** — server, camere, preferințe, retenție, sync manual |

### Mobil

<p>
  <img src="docs/screenshots/events-mobile.png" alt="Grid pe mobil" width="300">
  <img src="docs/screenshots/event-detail-mobile.png" alt="Detaliu pe mobil" width="300">
</p>

Pe telefon filtrele pornesc pliate — prima pagină arată evenimente, nu formularul de filtre.

## Stack

| Strat | Alegere | De ce |
|---|---|---|
| Backend | Rust + [laravel-rust](https://laravel.com/rust) 0.1.6 (Axum + Tokio) | request handling, auth, migrări, queue |
| Frontend | [SolidJS](https://www.solidjs.com) + Inertia v3 + TypeScript + Tailwind v4 | reactivitate fină fără virtual DOM, pagini server-renderizate |
| Date | PostgreSQL 16 | read model cu JSONB, FTS și indexuri parțiale |
| Cache | Redis 7 (opțional) | timeline-uri 10 s; aplicația merge și fără el |
| Media | nginx ca proxy same-origin `/frigate/` | HLS, thumbnails și WSS direct din Frigate, fără să treacă prin Rust |

## Pornire rapidă (dezvoltare)

Necesită Rust, Node 22+, PostgreSQL 16 și (opțional) Redis.

```sh
cp .env.example .env          # completează FRIGATE_URL și DATABASE_URL
cargo run -- migrate
npm ci && npm run build
cargo run                     # http://127.0.0.1:8000
```

Pentru HLS și live e nevoie de proxy-ul nginx: vezi [`deploy/README.md`](deploy/README.md) §7, care explică și de ce media nu trece prin Rust.

## Deploy

Stack-ul de producție e un compose separat care se alătură rețelei Frigate — Frigate rămâne neatins.

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
```

Pentru un host accesibil doar prin VPN (TLS terminat de un reverse proxy extern sau de Netbird), se adaugă și [`deploy/docker-compose.vpn.yml`](deploy/docker-compose.vpn.yml).

Instanța de producție e în rețeaua **Netbird**: `https://nvr-cogealac.dn.onlinedigital.ro` → `100.116.148.12:8088`.

- [`deploy/bootstrap.sh`](deploy/bootstrap.sh) — primul deploy, idempotent: `.env` generat, build, migrări, primul cont.
- [`deploy/update.sh`](deploy/update.sh) — pentru cron: nu face nimic dacă upstream nu are commit nou; altfel rebuild, migrare și **rollback automat** dacă aplicația nu devine sănătoasă.
- [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md) — instalare, upgrade, backup/restore, depanare la 2 noaptea.

## Cum e construit

Câteva decizii care se văd în cod:

- **Un singur origin.** Browserul vorbește doar cu aplicația; nginx proxy-ează `/frigate/` path-preserving către Frigate. HLS, thumbnails și WSS ajung direct, cu `sendfile` și `Range` nativ, fără un buffer în userspace.
- **Read model local, nu proxy de API.** Evenimentele sunt sincronizate în PostgreSQL, ca filtrarea, căutarea și paginarea să fie indexate local. Frigate paginează doar cu `offset` și nu are căutare text.
- **Interval, nu eveniment.** Evenimentele apropiate se contopesc în intervale continue (pad 4 s, gol ≤ 20 s), fiecare cu un manifest HLS. „Next event" devine un seek.
- **Un singur scriitor.** Sync-ul ia un `pg_try_advisory_lock` pe o conexiune privată; Redis nu e pe calea critică.
- **Serverul rămâne sursa de adevăr.** `firstPage` vine din DB cu același parser de query-string ca API-ul JSON, iar UI-ul optimist se reconciliază cu răspunsul serverului.

Documentația de arhitectură e în [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md), referința API măsurată pe Frigate 0.18.4 în [`docs/frigate-api.md`](docs/frigate-api.md), iar istoricul celor 33 de PBIs (inclusiv ce a fost deviat și de ce) în [`pbis/`](pbis/).

## Teste

```sh
cargo test          # 212 teste: client Frigate pe wiremock, schema, sync, auth, API, SSE
npm run types:check
npx vitest run      # 370 teste
npm run build
```

## Limitări cunoscute

Onest, pentru că sunt notate în evidence-ul fiecărui PBI:

- **Cronologia încarcă greu la rece** (~10 s pentru o zi): ferestrele de 2 h se derivează secvențial. Următorul pas e paralelizarea lor.
- **ETag-ul feed-ului se schimbă la fiecare ciclu de sync**, pentru că suprapunerea de 60 s re-upsertuiește cel mai recent eveniment.
- **Retenția e o preferință stocată**, nu o curățenie aplicată; ștergerea metadatelor vechi nu e implementată.
- **MQTT nu e folosit**: sincronizarea e prin polling la 15 s, deci un eveniment poate apărea cu întârziere de până la 15 s. Frigate publică deja pe `frigate/events`, deci e o îmbunătățire naturală.
- **Fără Playwright în repo**: verificările în browser există, dar au rulat manual, nu în CI.
- **`trust_proxies` nu e configurat**: în spatele unui reverse proxy, rate-limit-ul de login vede IP-ul proxy-ului, nu al clientului.
- Unele funcții ale Frigate 0.18 nu există pe build-ul curent (`/recordings/coverage`, ruta pinned `main`); aplicația le detectează și degradează, iar [`docs/frigate-api.md`](docs/frigate-api.md) documentează exact ce răspunde serverul.

## Licență

MIT — vezi [`LICENSE.md`](LICENSE.md).
