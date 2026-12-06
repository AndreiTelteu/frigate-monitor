---
id: "000"
title: "Documentație de bază: plan, referință API, board"
status: "Done"
depends_on: []
owner: "docs"
started_at: "2026-12-05T00:00:00Z"
completed_at: "2026-12-06T00:00:00Z"
phase: "0 — Spike"
estimate_days: 1
module: docs
---

# 000 · Documentație de bază: plan, referință API, board

## Obiectiv

Fixați în scris arhitectura, matematică de seek și contractul Frigate, înainte de orice cod. Board-ul de față derivă din aceste documente și nu le contrazice.

## Livrat

- [x] `IMPLEMENTATION_PLAN.md` — arhitectură, model de date, API-ul aplicației, frontend, player/seek, sync/SSE, securitate, testare, DevOps, faze, riscuri, decizii.
- [x] `docs/frigate-api.md` — auth, evenimente, media, coverage/timelines, mapping VOD, live/go2rtc, rețetă de sync, capcane, matrice 0.18.
- [x] `pbis/README.md` + board-ul `To Do` / `In Progress` / `Done`.

## Decizii fixate aici (nu se rediscută în PBI-uri)

| Decizie | Consecință |
|---|---|
| single-household | un singur `frigate_server` activ, 1–3 utilizatori, fără roluri complexe |
| Frigate 0.18 | `coverage?timelines=true` garantat; verificare `/api/version` la boot |
| PostgreSQL 16 | read model local, JSONB + FTS + advisory locks |
| Redis 7 | cache/locks/rate limit/pub-sub, degradare grațioasă |
| nginx pentru media/live | Rust doar pe planul de control |
| go2rtc | live prin MSE, WebRTC opțional |

## Verificare

- Documentele au fost cross-checked cu sursa Frigate 0.18 (`frigate/api/event.py`, `media.py`, `record.py`, `camera.py`, `util/recording_coverage.py`).

## Evidence

- **Comenzi:** `git log --oneline` (commit-ul de documentație).
- **Rezultat:** plan + referință API + board publicate.
- **Limitări:** estimările sunt orientative; bugetele de performanță devin criterii doar unde sunt citate explicit.

## Referințe

- [IMPLEMENTATION_PLAN.md](../../IMPLEMENTATION_PLAN.md)
- [docs/frigate-api.md](../../docs/frigate-api.md)
- [pbis/README.md](../README.md)
