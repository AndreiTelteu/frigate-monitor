---
id: "030"
title: "Export + share link"
status: "To Do"
depends_on: ["013", "015"]
owner: null
started_at: null
completed_at: null
phase: "6 — Polish"
estimate_days: 0.5
module: frontend-events
---

# 030 · Export + share link

## Obiectiv

Ieșirea din aplicație: descărcare clip, export JSON al metadatelor și link direct către un eveniment sau o poziție din timeline.

## Context

`clip.mp4` este chunked, fără `Content-Length` → **nu e seekable**, doar download/debug. Share-ul folosește deep link-uri deja existente. A se citi `IMPLEMENTATION_PLAN.md` §6.3, §7.1 și `docs/frigate-api.md` §3.

## Criterii de acceptare

- [ ] Download clip prin `/frigate/api/events/{id}/clip.mp4?padding=3`, cu nume de fișier clar (`<camera>_<timestamp>.mp4`).
- [ ] Export JSON cu metadatele evenimentului (inclusiv note/tag-uri, dacă există).
- [ ] Share link: copiere URL cu poziția curentă (`?at=<epoch>&event=<id>`), funcțional la deschidere.
- [ ] UI marchează explicit că `clip.mp4` este pentru download, nu pentru redare/seek.
- [ ] Teste: `Content-Type` la export, URL round-trip, nume fișier sigur (fără path traversal).

## Note de implementare

- Exportul JSON nu include credențiale sau URL-uri interne semnificative.
- Share link-ul nu expune token-ul; cookie-ul rămâne necesar.
- Nu se adaugă export video transcodat în v1.

## Verificare

```sh
npx playwright test e2e/export-share.spec.ts
curl -sI http://localhost/frigate/api/events/<id>/clip.mp4
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.3, §7.1
- `docs/frigate-api.md` §3
