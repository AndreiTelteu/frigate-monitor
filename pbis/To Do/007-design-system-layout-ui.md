---
id: "007"
title: "Design system, layout, primitive UI"
status: "To Do"
depends_on: ["001"]
owner: null
started_at: null
completed_at: null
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

- [ ] `resources/js/styles/app.css` cu tokens: culori (inclusiv semantice pentru label-uri), spacing, radius, typography, elevation, dark default.
- [ ] `layouts/AppLayout.tsx`: nav Events / Timeline / Live / Settings, responsive, stare activă.
- [ ] Primitive: `Button`, `Input`, `Select`, `Dialog`, `Toast`, `Skeleton`, `Badge`, `EmptyState`, `ErrorState`.
- [ ] Componentele acceptă `class` și props ARIA; focus-visible vizibil.
- [ ] `prefers-reduced-motion` respectat global.
- [ ] Regulă documentată și verificată în review: fără destructurare de props în Solid; semnale/store local, fără store global.
- [ ] Pagina `/_design` (dev only) sau echivalent care arată toate primitivele.
- [ ] `tsc --noEmit` și `vitest` trec; un test de randare pentru `Button`/`EmptyState`.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.1, §6.4, §6.6
