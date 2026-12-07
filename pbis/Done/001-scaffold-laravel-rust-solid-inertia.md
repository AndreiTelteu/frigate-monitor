---
id: "001"
title: "Scaffold Laravel Rust + SolidJS + Inertia v3"
status: "Done"
depends_on: []
owner: "scaffold-01"
started_at: "2026-12-06T21:42:13.229Z"
completed_at: "2026-12-07T01:13:26.323Z"
phase: "0 — Spike"
estimate_days: 1.5
module: scaffold
---

# 001 · Scaffold Laravel Rust + SolidJS + Inertia v3

## Obiectiv

Un schelet care pornește în dev și în release: Laravel Rust (Axum + Tokio) servește Inertia v3, iar frontend-ul este **SolidJS** prin `inertia-adapter-solid` — nu React. Împreună cu 002, închide spike-ul blocant F0.

## Context

Laravel Rust este beta 0.1.x: versiunea se fixează exact, iar codul care atinge framework-ul se izolează. Adapterul Solid este comunitar, deci folosim doar nucleul stabil (`Link`, `router`, `usePage`, `usePoll`) — fără `Deferred`/`InfiniteScroll`/`merge`. A se citi `IMPLEMENTATION_PLAN.md` §2, §3.1, §6.1 și §16.

## Criterii de acceptare

- [x] `git init` + commit pentru documentație; `.gitignore` acoperă `target/`, `node_modules/`, `.env`, `storage/`, `public/build/`, `.worktrees/*`.
- [x] Schelet Laravel Rust generat (`laravel new frigate-monitor --rust` sau CLI-ul oficial echivalent) și `cargo run` pornește.
- [x] Dependențe frontend: `solid-js`, `hls.js`, `@tanstack/solid-virtual`; dev: `vite-plugin-solid`, `@solidjs/meta`, `inertia-adapter-solid`.
- [x] `vite.config.ts`: `solid({ ssr: true })` + plugin Inertia cu `frameworks: inertiaSolidFramework`.
- [x] `tsconfig.json`: `jsx: preserve`, `jsxImportSource: solid-js`.
- [x] `resources/views/app.html`: fără `vite_react_refresh()`; păstrează `{{ inertia }}` și `{{ vite(...) }}`.
- [x] `resources/js/app.tsx` folosește `createInertiaApp()` din adapter; pagina `Events/Index` se randează din props.
- [x] `<Link>`, `usePage`, back/forward funcționează.
- [x] Versiunea framework-ului fixată exact (`laravel-rust = "=0.1.x"`); codul de framework izolat în `src/http/`, `src/routes/`, `src/models/`; logica pură (client Frigate, timeline, sync) în module Rust separate.
- [x] `npm run build` și `cargo build --release` trec.
- [x] Pagină-spike temporară care afișează 10 evenimente reale (apel direct `reqwest` la `/api/events?limit=10`) și un `<video>` HLS pe `/frigate/vod/event/{id}/master.m3u8`; marcată explicit ca spike, înlocuită de 005/011/015.

## Note de implementare

- Spike-ul din 001 poate folosi un `reqwest` minimal; abstracția tipizată vine în 005.
- HLS-ul se cere de la **`/vod/`**, niciodată `/api/vod/.../master.m3u8`.
- Dacă Vite + Solid + plugin-ul Inertia nu se combină, decizia se ia acum: adapter manual (`resolve`/`setup`) sau React doar pentru shell (nu recomandat). Nu se amână în F1.
- Nu se instalează pachete React rămase în scaffold.

## Verificare

```sh
npm ci
npm run build
npx tsc --noEmit
cargo fmt --check
cargo clippy -- -D warnings
cargo build --release
cargo run --release   # pagina spike trebuie să servească 10 carduri + video
```

## Evidence

- **Comenzi:** `npm ci` (0, 155 pachete) · `npm run build` (0) · `npm run types:check` (0) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (0, 2 teste) · `cargo build --release` (0). Detalii în `pbis/evidence/001.json`.
- **Rezultat:** Aplicația release servește pagina spike din Frigate real (`FRIGATE_URL=http://cogealac.nvr:5000`, fără token). `GET /` → `200`; `data-page` conține `"error":null`, **10 evenimente** reale (camera `curte`, `has_clip:true`) și `videoSrc = http://cogealac.nvr:5000/vod/event/1796379544.703305-lsyqwz/master.m3u8` (calea `/vod/`, nu `/api/vod/`). `GET /about`, `GET /events`, `GET /api/version` → `200`. Frontend-ul este SolidJS: `solid-js` + `vite-plugin-solid` + `inertia-adapter-solid@1.0.0-beta.9`, zero pachete React.
- **Limitări:** (1) Spike-ul cheamă Frigate **direct** (`FRIGATE_URL` / `FRIGATE_VOD_BASE`); proxy-ul same-origin `/frigate/` vine în 002. (2) Randare doar client-side (`ssr: false`), SSR nu e cerut de 001. (3) `@tanstack/solid-virtual` este instalat conform criteriului, dar nefolosit până la 011. (4) `cargo test` are nevoie de Postgres pornit: testele de scaffold pornesc aplicația, deci `DatabaseServiceProvider` cere o conexiune validă (`DATABASE_URL`), iar rolul trebuie să aibă `CREATEDB` pentru baza de test efemeră. (5) Un proces `frigate-monitor.exe` rămas de la verificarea spike-ului ținea `target/.../release/frigate-monitor.exe`; directorul a fost redenumit `release.locked` pentru a re-linka, iar `release/` a fost reconstruit din cache-ul partajat.

## Referințe

- `IMPLEMENTATION_PLAN.md` §2, §3.1, §6.1, §16
- `docs/frigate-api.md` §3 (media), §10 (matrice 0.18)
