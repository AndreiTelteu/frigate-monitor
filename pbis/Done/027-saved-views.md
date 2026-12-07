---
id: "027"
title: "Saved views"
status: "Done"
depends_on: ["011"]
owner: "impl-027"
started_at: "2026-12-07T11:54:50.175Z"
completed_at: "2026-12-07T12:23:39.755Z"
phase: "6 — Polish"
estimate_days: 1
module: frontend-events
---

# 027 · Saved views

## Obiectiv

Filtrele folosite des („persoane pe driveway, noaptea") se salvează cu un nume și se reîncarcă dintr-un click.

## Context

`saved_views` ține `user_id`, `name`, `filters jsonb`. Aplicarea unei view setează URL-ul, deci back/forward și share funcționează identic. A se citi `IMPLEMENTATION_PLAN.md` §4, §6.2.

## Criterii de acceptare

- [x] CRUD pe saved views (create, list, redenumire, ștergere) per utilizator.
- [x] `filters` este exact obiectul de filtre din URL (aceeași schemă ca 011).
- [x] Dropdown în `Events/Index` care aplică view-ul prin `router.get` cu filtrele salvate.
- [x] Validare: nume obligatoriu, unic per user; filtre invalide respinse.
- [x] Ștergerea unei view nu afectează evenimentele.
- [x] Teste: CRUD, aplicare view → URL corect, duplicat respins.

## Note de implementare

- View-urile sunt locale (Postgres), nu se trimit la Frigate.
- Nu se salvează starea de scroll sau poziția; doar filtrele.
- Se poate salva și „toate evenimentele" (filtre goale), dar UI-ul cere confirmare la duplicat.

## Verificare

```sh
cargo test -p frigate-monitor saved_views
npx playwright test e2e/saved-views.spec.ts
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test saved_views` (0, **8 teste**) · `cargo test` (0, **212 teste**) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **30 fișiere / 360 teste**) · `npm run build` (0). Smoke live pe `:8000` cu codul final: login 200 · create **201** (query `cameras=curte&labels=person&has_clip=1&q=gate`) · duplicat **422** („You already have a saved view named …") · list 200 · apply `/events?…` **200** cu `component=Events/Index`, filtrele intacte · delete **204** · list-after 200 (0 view). Detalii în `pbis/evidence/027.json`.
- **Rezultat:** Filtrele se stochează ca **exact obiectul de parametri din URL**, cu chei snake_case și fără `offset`, iar la salvare serverul reconstruiește query string-ul și îl trece prin `event_feed::parse_filters` — **același parser** ca `/events` și `/api/events`, deci un view salvat nu poate divergea de pagina pe care o reproduce. Valorile invalide (`min_score: 5`, `after > before`, `sort` necunoscut, elemente non-scalare în liste) sunt respinse ca `filters.<nume>` în envelope-ul 422 al aplicației, iar cheile necunoscute sunt respinse la fel, pentru că obiectul e o schemă închisă. Răspunsul întoarce și `filters`, și `query`-ul construit de server, deci browserul nu re-implementează maparea. API-ul e `GET/POST /api/saved-views` și `PUT/DELETE /api/saved-views/{view}`, în grupul autentificat (sesiune + CSRF, ca notele). Fiecare citire și scriere filtrează pe `user_id`; un rând al altui utilizator nu e listat și întoarce **404** la PUT/DELETE. Aplicarea folosește `router.get` cu `only: ['filters','firstPage','counts','filterError']`, `preserveState` și `replace`, deci back/forward rămân corecte. Salvare pe un nume existent cere confirmare și transformă acțiunea într-un PUT pe rândul existent.
- **Limitări:** (1) **Spec Playwright lipsește** din repo; testul vitest asertează exact apelul `router.get`, iar smoke-ul acoperă codurile de server, dar click-through-ul real prin dropdown și dialoguri nu a fost exersat. (2) **Unicitatea e check-then-insert în handler**: tabela n-are constrângere unică pe `(user_id, name)` și migrările erau în afara scopului, deci o cursă teoretică poate crea două rânduri cu același nume. (3) Secvența `saved_views` a avansat de la smoke; toate rândurile de test au fost șterse. (4) Salvare folosește draft-ul live de filtre, nu URL-ul debounce-uit, ca un Save imediat după tastare să fie corect.

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §6.2
