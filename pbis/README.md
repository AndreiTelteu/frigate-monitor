# Frigate Monitor — board de PBI-uri

> Backlog executabil derivat din [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) și [docs/frigate-api.md](../docs/frigate-api.md).
> Fiecare PBI este o unitate livrabilă și verificabilă; planul rămâne sursa de adevăr pentru arhitectură și matematică.

## Ce construim

UI specializat pentru **revizuirea evenimentelor Frigate**, nu o copie a interfeței Frigate:

1. **seek exact** pe timp de perete, folosind `coverage?timelines=true` + `realized_timelines`;
2. **un singur manifest HLS per interval continuu** — 20 de evenimente apropiate = un `master.m3u8`, iar „next event" e un `currentTime = ...`, nu un reload;
3. **navigare rapidă** între evenimente (mod review, 0.5×–4×, prev/next, timeline cu thumbnails);
4. **read model local în Postgres** — filtrare/sortare/căutare instant, independent de Frigate;
5. **live view** prin go2rtc (MSE implicit, WebRTC opțional), fără media server suplimentar.

## Decizii fixate

| Decizie | Consecință |
|---|---|
| **single-household** | fără multi-tenant; un singur `frigate_server` activ; 1–3 utilizatori |
| **Frigate 0.18** | versiune unică țintă; fără ramură 0.16; verificare `/api/version` la boot |
| **PostgreSQL 16** | JSONB + FTS + advisory locks; scalează la milioane de rânduri |
| **Redis 7** | cache, locks, rate limit, pub/sub; **nu** e pe calea critică |
| **nginx** | servește media + live; Rust doar pe planul de control |
| **go2rtc** | live prin MSE (`/live/mse/api/ws`), WebRTC opțional |

## Arhitectură, pe scurt

```text
Browser (Solid + Inertia + hls.js + EventSource)
   │  /frigate/{api,vod,live}/*      → nginx → frigate:5000
   │  /, /api/*                     → nginx → app:8080 (Laravel Rust)
   ▼
Laravel Rust (Axum)  ──reqwest──▶  Frigate 0.18 (FastAPI + nginx-vod + go2rtc)
   │
   ├── PostgreSQL (read model: events, cameras, notes, tags, sync cursors)
   └── Redis (cache, locks, rate limit, pub/sub)
```

Reguli care nu se rediscută în PBI-uri:

- **HLS stă la `/vod/...`**, nu la `/api/vod/...`. `/api/vod/...` e doar mapping JSON.
- Proxy-ul are **un singur prefix `/frigate/`**, path-preserving.
- Cookie `frigate_token`, `Path=/frigate` — acoperă api + vod + live.
- SSE-ul aplicației e `/api/stream` (ca să nu se confunde cu `/frigate/live/`).
- `clip.mp4` e chunked, fără `Content-Length` → **nu e seekable**; doar download/debug.
- Un manifest are limita de **1080 clips** → ferestre de 1–2 h.
- Preferă hls.js (inclusiv pe iOS când e suportat); HLS nativ doar fallback.

## Cum funcționează board-ul

```
pbis/
  README.md            # acest fișier
  To Do/               # eligibile după dependențe
  In Progress/         # revendicate, cu owner + started_at
  Done/                # finalizate, cu completed_at + Evidence
  evidence/            # NNN.json pentru `loop-pbi finish`
  To Do/001-....md
```

Coloana (directorul) este adevărul fizic; câmpul `status` doar o reflectă. Un fișier nu poate exista în două coloane.

### Schema frontmatter (acceptată de CLI)

```yaml
---
id: "009"
status: "To Do"          # To Do | In Progress | Done
depends_on: ["004", "005"]
owner: null              # ex. "events-01" la claim
started_at: null         # ISO 8601 la claim
completed_at: null       # ISO 8601 la finish
---
```

### Tranziții

```sh
SKILL="C:/Users/Andrei/.agents/skills/loop-pbi"
bun "$SKILL/scripts/loop-pbi.ts" scan   --root "F:/Sites/Frigate-Monitor"
bun "$SKILL/scripts/loop-pbi.ts" ready  --root "F:/Sites/Frigate-Monitor"
bun "$SKILL/scripts/loop-pbi.ts" claim  009 --agent events-01 --root "F:/Sites/Frigate-Monitor"
bun "$SKILL/scripts/loop-pbi.ts" finish 009 --evidence "pbis/evidence/009.json" \
  --root "F:/Sites/Frigate-Monitor" --allow-project-commands
```

- `claim` mută fizic `To Do → In Progress` și scrie `owner`/`started_at`.
- `finish` rulează `checks` din evidence, validează board-ul și mută în `Done`; dacă pică, face rollback în `In Progress`.
- Orchestratorul (nu subagentul) mută fișierele pe board-ul canonic și face Git.
- `--allow-project-commands` se dă doar după ce s-au citit comenzile din evidence.

### Evidence (obligatoriu la finalizare)

În PBI, secțiunea `## Evidence` se completează cu: comenzi rulate, rezultat, limitări.
În plus, `pbis/evidence/NNN.json`:

```json
{
  "id": "009",
  "criteriaSatisfied": true,
  "result": "API de evenimente implementat; filtre, sortare și paginare acoperite de teste.",
  "limitations": "Fără căutare full-text (vezi 010).",
  "checks": [["cargo", "test", "-p", "frigate-monitor", "events"]]
}
```

Nu se declară „pass" pentru comenzi neexecutate și nu se inventează evidence.

## Faze și PBI-uri

Est. = zile lucrătoare orientative (1 dev). Total ≈ **44 zile**; MVP utilizabil după **F4 + sync simplu** ≈ 35 zile.

| Fază | PBI | Livrabil | Est. |
|---|---|---|---|
| 0 · Spike 🔴 blocantă | 001–002 | stack-ul și media rulează cap-coadă | 3 |
| 1 · Fundație | 003–008 | DB, client Frigate, auth, UI shell, CI | 6 |
| 2 · Evenimente | 009–013 | listă, filtre, căutare, detaliu | 8 |
| 3 · Player | 014–019 | seek exact, next/prev, timeline, scrubber | 10 |
| 4 · Live | 020–021 | grilă MSE, ciclu de viață | 5 |
| 5 · Sync | 022–024 | backfill/incremental, SSE, health | 5 |
| 6 · Polish | 025–032 | settings, note, i18n, deploy | 7 |

## Lista completă

Fiecare rând este un fișier `pbis/To Do/NNN-<slug>.md` (sau `Done/` după finalizare). `000` documentează deja livratul și stă în `Done/`.

| ID | Titlu | Depinde de | Est. |
|---|---|---|---|
| 000 | Documentație de bază (plan + referință API + board) | — | done |
| 001 | Scaffold Laravel Rust + SolidJS + Inertia v3 | — | 1.5 |
| 002 | Proxy nginx same-origin: HLS + WSS + cookie | — | 1.5 |
| 003 | Servicii locale: Postgres 16 + Redis 7 | — | 0.5 |
| 004 | Schema DB, migrări, modele, indexuri | 003 | 1.5 |
| 005 | FrigateClient tipizat (reqwest, retry, erori) | 001 | 1 |
| 006 | Auth: login local + login Frigate + cookie | 001, 004, 005 | 1.5 |
| 007 | Design system, layout, primitive UI | 001 | 1 |
| 008 | CI: fmt, clippy, tsc, vitest, teste | 001, 003 | 0.5 |
| 009 | API evenimente (filtre, sortare, paginare, ETag) | 004, 005 | 2 |
| 010 | Căutare locală + filtrare zone (FTS/trgm, JSONB) | 004, 009 | 1.5 |
| 011 | `Events/Index`: grid virtualizat + filtre + URL state | 007, 009, 010 | 2.5 |
| 012 | Thumbnails: lazy, sizing, hover opțional | 002, 011 | 0.5 |
| 013 | `Events/Show`: metadate, poster, prev/next, deep link | 011, 012 | 1.5 |
| 014 | API coverage/timelines + lib seek (`manifestTime`/`wallTime`) | 004, 005 | 2 |
| 015 | Componentă HLS player (hls.js, startPosition, erori) | 002, 007, 014 | 2 |
| 016 | Merge intervale + navigare next/prev fără reload | 014, 015 | 2 |
| 017 | Pagina `Timeline`: zi, spans, gaps, markers | 011, 014 | 1.5 |
| 018 | Scrubber cu thumbnails (coadă, LRU, prefetch) | 014, 015 | 1.5 |
| 019 | Moduri de redare + keyboard + playbackRate | 015, 016 | 1 |
| 020 | `Live/Index`: grilă + MSE prin `video-rtc.js` | 002, 007 | 3 |
| 021 | Ciclu de viață live: lazy, visibility, audio, retry | 020 | 2 |
| 022 | Sync worker: backfill + incremental + reconciliere | 004, 005 | 2.5 |
| 023 | SSE `/api/stream` + store client + fallback polling | 011, 022 | 1.5 |
| 024 | Health, version-check, banners stare | 002, 006, 022 | 1 |
| 025 | Settings: server, camere, preferințe | 006, 007, 022 | 1.5 |
| 026 | Note + tag-uri | 004, 013 | 1.5 |
| 027 | Saved views | 011 | 1 |
| 028 | i18n RO/EN | 007, 011 | 1 |
| 029 | A11y: player, scrubber, grid, live | 011, 013, 015, 017, 020 | 0.5 |
| 030 | Export + share link | 013, 015 | 0.5 |
| 031 | Deploy: compose producție + backup + runbook | 002, 003, 022 | 0.5 |
| 032 | Metrics + logging structurat | 005, 022 | 0.5 |

## Definition of Done

1. Toate criteriile din PBI sunt bifate; nimic nu e marcat „pass" fără să fi rulat.
2. Gate-urile locale relevante trec (`cargo fmt --check`, `clippy -D warnings`, `cargo test`, `tsc --noEmit`, `vitest`, după caz).
3. `## Evidence` completat + `pbis/evidence/NNN.json` valid.
4. Fișierul e unic în `Done/`, absent din `To Do/` și `In Progress/`.
5. Commit cu trailere `PBI: NNN`, `PBI-Phase: integration`, `PBI-Checks`, `PBI-Evidence`, `PBI-Limitations`.
6. Documentația afectată actualizată (plan/API/README), fără a slăbi criterii.

## Reguli de lucru

- Un PBI atinge un singur modul dominant; contractele partajate se schimbă doar în PBI-ul care le deține.
- Nu se inventează endpoint-uri Frigate: orice rută folosită trebuie să existe în [docs/frigate-api.md](../docs/frigate-api.md) §10 (matrice 0.18).
- Verificările pe hardware (H.265, 4 camere live, CPU) se fac pe Frigate real; dacă nu există acces, PBI-ul rămâne `In Progress` cu blocker documentat.
- Estimările nu sunt angajamente; bugetul de performanță din plan (§6.6) este însă criteriu de acceptare acolo unde e citat.
