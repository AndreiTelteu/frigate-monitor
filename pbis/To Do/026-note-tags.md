---
id: "026"
title: "Note + tag-uri"
status: "To Do"
depends_on: ["004", "013"]
owner: null
started_at: null
completed_at: null
phase: "6 — Polish"
estimate_days: 1.5
module: notes-tags
---

# 026 · Note + tag-uri

## Obiectiv

Valoarea adăugată peste Frigate: note proprii și tag-uri pe evenimente, ca review-ul să lase urme. Datele sunt locale și nu depind de Frigate.

## Context

`event_notes` (server, event, user, body) și `tags` + `event_tags`. Endpoint-uri `POST /api/events/:id/notes` și `POST /api/events/:id/tags`. A se citi `IMPLEMENTATION_PLAN.md` §4, §5.2, §6.3, §9.

## Criterii de acceptare

- [ ] `POST /api/events/:id/notes` creează notă; `GET` include notele în `Events/Show`.
- [ ] Ștergere notă proprie (sau de admin) cu confirmare.
- [ ] `POST /api/events/:id/tags` attach/detach tag; tag-uri colorate.
- [ ] UI în `Events/Show`: listă note, formular, selector tag-uri; update optimist cu rollback la eroare.
- [ ] Tag-uri reutilizabile (tabel `tags`), creare inline dacă nu există.
- [ ] Audit log: user, event, acțiune, IP pentru note/tag-uri/ștergeri.
- [ ] Autorizare: doar utilizatorul autentificat; notele altui user nu se șterg (decizie documentată).
- [ ] Teste: create/list/delete notă, attach/detach tag, autorizare, audit.

## Note de implementare

- Notele nu se trimit la Frigate; sunt strict locale.
- Ștergerea unui eveniment din cache cascadează notele și legăturile de tag-uri.
- Căutarea în note nu e în v1; dacă se adaugă, se extinde `search` (vezi 010).
- Tag-urile au `server_id` pentru izolare, chiar dacă e un singur server.

## Verificare

```sh
cargo test -p frigate-monitor notes_tags
npx playwright test e2e/notes.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §5.2, §6.3, §9
