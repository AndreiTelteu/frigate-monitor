---
id: "019"
title: "Moduri de redare + keyboard + playbackRate"
status: "Done"
depends_on: ["015", "016"]
owner: "impl-019"
started_at: "2026-12-07T10:01:29.391Z"
completed_at: "2026-12-07T10:41:01.353Z"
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

- [x] Moduri `Single`, `Review`, `Continuous`, `Loop`, selectabile din UI și persistate în preferințe.
- [x] Review: la sfârșitul evenimentului + 2 s sare la următorul; gap-urile se sar fără a cere segmentul lipsă.
- [x] Continuous: redă tot intervalul, fără sărituri.
- [x] Loop: reluare automată a evenimentului curent.
- [x] Viteze 0.5×, 1×, 1.5×, 2×, 4×; se păstrează la next/prev și la schimbarea manifestului.
- [x] Scurtături: `Space`, `←/→` ±5 s, `Shift+←/→` ±30 s, `[`/`]` prev/next, `,`/`.` cadru cu cadru (pauză), `F` fullscreen, `M` mute, `1–4` viteza.
- [x] Fullscreen și Picture-in-Picture funcționale.
- [x] Teste: tranziții de mod, keymap complet, clamp viteză, review sare gap.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run resources/js/components/player` (0, **50 teste**) · `npx vitest run` (0, **25 fișiere / 299 teste**) · `npm run build` (0) · `cargo fmt/clippy/test` (0, 149 teste). Verificare live în Chromium prin nginx: butoanele de mod (**Single / Review / Continuous / Loop**) comută `aria-pressed` și se restaurează după reload; pe un eveniment scurt, **Loop** reia (17,5 s → 6,2 s), **Single** pauzează la `end_time`, **Review** pauzează la `end_time + 2 s`, **Continuous** merge până la capătul intervalului; pe un cluster de 70 marcaje, **Review** sare automat la următorul eveniment **înregistrat** cu `data-manifest-switches` rămânând **1** (seek în manifest, fără reload); tastele `3/2/4/1` → 2×/1,5×/4×/1×, iar **2× a supraviețuit unei comutări între intervale** (switch 1 → 2) și unui reload; mute păstrat; PiP verificat. Zero erori în consolă. Detalii în `pbis/evidence/019.json`.
- **Rezultat:** `modes.ts` definește cele patru moduri și decizia lor pe **evenimentul aflat sub playhead**, nu pe ultimul selectat — deci schimbarea modului după o redare continuă acționează pe ce se aude, nu pe ce s-a deschis ultima dată. `keyboard.ts` are keymap-ul complet, cu gardă pentru câmpuri de text, politică de repeat, seek clampat și frame-step. Preferințele (mod + rată) se persistă în `localStorage` pe chei proprii, urmând pattern-ul din live. Player-ul e **singurul scriitor** al `playbackRate`/`muted` și reaplică alegerea după fiecare `attachMedia`, pentru că un load MediaSource le resetează. Două bug-uri reale găsite la verificarea live și reparate: `<select>`-ul de viteză afișa 0,5× în timp ce video rula la 1× (Solid seta `value` înainte ca `<For>` să creeze opțiunile), și rata controlată era suprascrisă la `MANIFEST_PARSED` de valoarea inițială păstrată.
- **Limitări:** (1) **Frame-step-ul e 1/30 s**, o aproximare: payload-ul de playback nu conține fps. (2) **Fullscreen nu e verificat vizual** — `requestFullscreen` e apelat corect (stub în main-world), dar browserul de automatizare îl blochează cu „Permissions check failed". (3) **Chainarea la capătul unui interval continuu** nu a fost exercitată live (ar cere redarea integrală a unui interval); decizia e acoperită unitar, iar calea de comutare reia loader-ul verificat. (4) **Sărirea unui eveniment neînregistrat** în modul Review e dovedită doar unitar (`nextRecordedEvent`). (5) Testele de tastatură sunt în `components/player/keyboard.test.ts`, nu în `lib/keyboard.test.ts` cum scrie PBI-ul — `lib/**` era în afara scopului agentului. (6) Pass-ul de accesibilitate rămâne la 029.

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.7, §10.3
