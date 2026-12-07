---
id: "007"
title: "Design system, layout, primitive UI"
status: "Done"
depends_on: ["001"]
owner: "ui-007"
started_at: "2026-12-07T02:39:26.552Z"
completed_at: "2026-12-07T02:58:47.588Z"
phase: "1 — Fundație"
estimate_days: 1
module: frontend
---

# 007 · Design system, layout, primitive UI

## Obiectiv

O bază vizuală coerentă și componente reutilizabile, ca paginile din F2–F6 să nu inventeze stiluri. Layout-ul trebuie să servească review-ul rapid: densitate mare, contrast bun, dark implicit.

## Context

Interfața este un tool de revizuire, nu o copie a Frigate. Se folosesc design tokens (CSS variables), un `AppLayout` cu navigație și primitive mici. Regula Solid: **nu se destructurează props** (rupe reactivitatea). A se citi `IMPLEMENTATION_PLAN.md` §6.1, §6.4, §6.6.

## Criterii de acceptare

- [x] `resources/css/app.css` (singurul entry Tailwind v4) cu tokens: culori (inclusiv semantice pentru label-uri), spacing, radius, typography, elevation, dark default. **Deviere de cale:** PBI-ul cerea `resources/js/styles/app.css`, dar `resources/css/app.css` este singurul punct de intrare Tailwind — un al doilea `@theme` ar rupe pipeline-ul, deci tokens stau acolo (documentat în `resources/js/README.md`).
- [x] `layouts/AppLayout.tsx`: nav Events / Timeline / Live / Settings, responsive, stare activă.
- [x] Primitive: `Button`, `Input`, `Select`, `Dialog`, `Toast`, `Skeleton`, `Badge`, `EmptyState`, `ErrorState`.
- [x] Componentele acceptă `class` și props ARIA; focus-visible vizibil.
- [x] `prefers-reduced-motion` respectat global.
- [x] Regulă documentată și verificată în review: fără destructurare de props în Solid; semnale/store local, fără store global.
- [x] Pagina `/_design` (dev only) sau echivalent care arată toate primitivele.
- [x] `tsc --noEmit` și `vitest` trec; un test de randare pentru `Button`/`EmptyState`.

## Note de implementare

- Nu se adaugă bibliotecă UI grea; primitivele sunt mici și controlate.
- Culorile pentru label-uri (person/car/dog/...) se centralizează într-un modul, ca timeline-ul și grid-ul să folosească aceleași.
- Layout-ul nu presupune SSR în v1; trebuie să funcționeze și hidratat.

## Verificare

```sh
npx tsc --noEmit
npx vitest run
npm run build
```

## Evidence

- **Comenzi:** `npm ci` (0, 224 pachete) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **2 fișiere / 6 teste**) · `npm run build` (0, 606 module, CSS 29,39 kB) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (0, 33 teste) · `cargo build --release` (0). Smoke pe binarul release: cu `APP_ENV=local`, `/`, `/events`, `/timeline`, `/live`, `/settings`, `/about`, `/_design` → toate **200**; cu `APP_ENV=production`, aceleași rute **200**, iar `/_design` → **404**. Detalii în `pbis/evidence/007.json`.
- **Rezultat:** `resources/css/app.css` definește tokens (canvas/surface/line/fg/accent/danger + `--color-label-*` pentru fiecare clasă Frigate) cu dark implicit, plus un bloc global `prefers-reduced-motion`. `AppLayout` are nav Events / Timeline / Live / Settings, responsive, cu `aria-current` și skip link; `/` se comportă ca Events. Nouă primitive (`Button`, `Input`, `Select`, `Dialog`, `Toast`, `Skeleton`, `Badge`, `EmptyState`, `ErrorState`, plus `LabelBadge`) folosesc `splitProps` (fără destructurare de props), primesc `class` și props ARIA, și au `focus-visible:ring` vizibil. Culorile de label sunt centralizate în `resources/js/lib/labels.ts` (token + fallback neutru pentru clase necunoscute), ca timeline-ul și grid-ul să folosească aceleași valori. `/_design` arată toate primitivele și e blocat **pe server** în producție. Vitest rulează cu jsdom și transform-ul Solid, cu teste reale de randare pentru `Button` și `EmptyState`.
- **Limitări:** (1) Fără review vizual în browser — nu am făcut capturi și nu am testat interacțiunea reală a `<dialog>` (`showModal` nu există în jsdom), doar smoke HTTP și inspecția CSS-ului construit. (2) `resources/js/pages/Design/Index.tsx` rămâne în manifest ca chunk lazy, deși ruta întoarce 404 în producție — doar cod de UI static, dar nu e „tree-shaken" afară. (3) jsdom e fixat la `^29.1.1` intenționat: 30/31 cer versiuni de Node peste `engines`-ul din `package.json`. (4) Paginile Timeline/Live/Settings sunt placeholder-e marcate explicit, înlocuite de 017/020/025.

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.1, §6.4, §6.6
