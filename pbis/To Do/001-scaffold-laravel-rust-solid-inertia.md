---
id: "001"
title: "Scaffold Laravel Rust + SolidJS + Inertia v3"
status: "To Do"
depends_on: []
owner: null
started_at: null
completed_at: null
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

- [ ] `git init` + commit pentru documentație; `.gitignore` acoperă `target/`, `node_modules/`, `.env`, `storage/`, `public/build/`, `.worktrees/*`.
- [ ] Schelet Laravel Rust generat (`laravel new frigate-monitor --rust` sau CLI-ul oficial echivalent) și `cargo run` pornește.
- [ ] Dependențe frontend: `solid-js`, `hls.js`, `@tanstack/solid-virtual`; dev: `vite-plugin-solid`, `@solidjs/meta`, `inertia-adapter-solid`.
- [ ] `vite.config.ts`: `solid({ ssr: true })` + plugin Inertia cu `frameworks: inertiaSolidFramework`.
- [ ] `tsconfig.json`: `jsx: preserve`, `jsxImportSource: solid-js`.
- [ ] `resources/views/app.html`: fără `vite_react_refresh()`; păstrează `{{ inertia }}` și `{{ vite(...) }}`.
- [ ] `resources/js/app.tsx` folosește `createInertiaApp()` din adapter; pagina `Events/Index` se randează din props.
- [ ] `<Link>`, `usePage`, back/forward funcționează.
- [ ] Versiunea framework-ului fixată exact (`laravel-rust = "=0.1.x"`); codul de framework izolat în `src/http/`, `src/routes/`, `src/models/`; logica pură (client Frigate, timeline, sync) în module Rust separate.
- [ ] `npm run build` și `cargo build --release` trec.
- [ ] Pagină-spike temporară care afișează 10 evenimente reale (apel direct `reqwest` la `/api/events?limit=10`) și un `<video>` HLS pe `/frigate/vod/event/{id}/master.m3u8`; marcată explicit ca spike, înlocuită de 005/011/015.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §2, §3.1, §6.1, §16
- `docs/frigate-api.md` §3 (media), §10 (matrice 0.18)
