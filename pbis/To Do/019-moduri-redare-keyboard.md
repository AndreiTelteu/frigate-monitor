---
id: "019"
title: "Moduri de redare + keyboard + playbackRate"
status: "To Do"
depends_on: ["015", "016"]
owner: null
started_at: null
completed_at: null
phase: "3 — Player"
estimate_days: 1
module: player
---

# 019 · Moduri de redare + keyboard + playbackRate

## Obiectiv

Modurile care fac review-ul rapid: Single, Review (sare peste găuri), Continuous, Loop. Plus scurtături de tastatură și viteză 0.5–4×.

## Context

Review: la `t > event.end + 2 s` sare la următorul eveniment și ignoră gap-urile. Continuous: redă tot intervalul. Loop: reia evenimentul. A se citi `IMPLEMENTATION_PLAN.md` §7.7, §10.3.

## Criterii de acceptare

- [ ] Moduri `Single`, `Review`, `Continuous`, `Loop`, selectabile din UI și persistate în preferințe.
- [ ] Review: la sfârșitul evenimentului + 2 s sare la următorul; gap-urile se sar fără a cere segmentul lipsă.
- [ ] Continuous: redă tot intervalul, fără sărituri.
- [ ] Loop: reluare automată a evenimentului curent.
- [ ] Viteze 0.5×, 1×, 1.5×, 2×, 4×; se păstrează la next/prev și la schimbarea manifestului.
- [ ] Scurtături: `Space`, `←/→` ±5 s, `Shift+←/→` ±30 s, `[`/`]` prev/next, `,`/`.` cadru cu cadru (pauză), `F` fullscreen, `M` mute, `1–4` viteza.
- [ ] Fullscreen și Picture-in-Picture funcționale.
- [ ] Teste: tranziții de mod, keymap complet, clamp viteză, review sare gap.

## Note de implementare

- Scurtăturile nu se activează când focusul e într-un input/textarea.
- `playbackRate` se aplică pe `video`, nu pe instanța `Hls`.
- Review folosește granițele evenimentului (`end_time`), nu durata manifestului.
- A11y completă (ARIA, focus) este în 029; aici se păstrează structura corectă.

## Verificare

```sh
npx tsc --noEmit
npx vitest run resources/js/lib/keyboard.test.ts
npx playwright test e2e/playback-modes.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.7, §10.3
