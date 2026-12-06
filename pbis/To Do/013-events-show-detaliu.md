---
id: "013"
title: "Events/Show: metadate, poster, prev/next, deep link"
status: "To Do"
depends_on: ["011", "012"]
owner: null
started_at: null
completed_at: null
phase: "2 — Evenimente"
estimate_days: 1.5
module: frontend-events
---

# 013 · Events/Show: metadate, poster, prev/next, deep link

## Obiectiv

Pagina de detaliu a unui eveniment: metadate complete, poster, navigare prev/next și link direct. Player-ul HLS complet vine în 015; aici se rezervă locul și se afișează posterul.

## Context

Layout pe două coloane pe desktop (player + timeline sus, metadate + note/tag-uri jos/dreapta); pe mobil player sticky sus. `prev/next` vin din `/api/events/:id/context`. A se citi `IMPLEMENTATION_PLAN.md` §5.1, §5.2, §6.3.

## Criterii de acceptare

- [ ] Ruta `GET /events/:id` → `Events/Show` cu props `event`, `playback`, `neighbors`, `notes`, `tags`.
- [ ] Metadate: cameră, label, sub-label, zone, scor, `start_time`/`end_time` formatate local, durată, placă, `false_positive`.
- [ ] Poster din `snapshot.jpg`; slot de player cu `hlsUrl` din `playback` (randat de 015).
- [ ] Prev/next din `context`, cu deep link și păstrarea poziției în listă la back.
- [ ] „Open in timeline" → `/timeline?camera=X&at=<start>&event=<id>`.
- [ ] Download clip (`clip.mp4`) etichetat clar „download/debug", nu redare.
- [ ] Copy link; loc pentru favorite (implementat în 025/027 după caz).
- [ ] 404 eveniment inexistent → pagină `Error` curată.
- [ ] Teste: context endpoint, deep link, 404, randare metadate.

## Note de implementare

- Posterul și URL-urile media vin **server-side**, nu se compun în client.
- `clip.mp4` este chunked, fără `Content-Length` → nu se folosește niciodată ca sursă de seek.
- Note/tag-uri sunt sloturi; funcționalitatea reală în 026.

## Verificare

```sh
npx tsc --noEmit
npx playwright test e2e/event-detail.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §5.1, §5.2, §6.3
- `docs/frigate-api.md` §2.3, §3 (clip.mp4 non-seekable)
