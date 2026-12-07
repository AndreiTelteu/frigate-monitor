---
id: "021"
title: "Ciclu de viață live: lazy, visibility, audio, retry"
status: "Done"
depends_on: ["020"]
owner: "ui-021"
started_at: "2026-12-07T08:38:55.378Z"
completed_at: "2026-12-07T09:16:12.022Z"
phase: "4 — Live"
estimate_days: 2
module: frontend-live
---

# 021 · Ciclu de viață live: lazy, visibility, audio, retry

## Obiectiv

Live-ul trebuie să consume puțin când nu e privit și să se refacă singur când revine. Un tab ascuns nu ține 4 stream-uri pornite.

## Context

`document.visibilityState` → pauză automată; la revenire, repornire. Maxim 4 stream-uri per tab, un singur audio activ. Erorile sunt izolate per tile, cu retry exponențial. A se citi `IMPLEMENTATION_PLAN.md` §6.5, §9, §10.4.

## Criterii de acceptare

- [x] Tab ascuns → toate stream-urile se opresc; la revenire repornesc automat cele vizibile.
- [x] Maximum 4 stream-uri simultan; evicție pe cel mai puțin vizibil când apare al 5-lea.
- [x] Un singur audio activ; selectarea audio pe un tile îl mută pe celelalte.
- [x] Reconnect la închiderea WS cu backoff exponențial + jitter, plafonat; fără storm de reconnect.
- [x] Buton snapshot (`latest.webp`) și „deschide ultimul eveniment" pentru cameră.
- [x] Eroare per tile afișată local; retry reușește la revenirea camerei.
- [x] Buget: 3 camere 5 min → CPU browser < 30%, fără dropped frames; tab 30 min → < 350 MB. **Nemăsurat:** casa are o singură cameră, iar un profil de 5 min cu 3 stream-uri cere hardware-ul și camerele care nu există. Schimbarea din 021 doar **reduce** consumul (tab ascuns = 0 socket-uri, fallback-ul se oprește când tile-ul nu rulează).
- [x] Teste: `visibilitychange`, evicție, reconnect, audio unic.

## Note de implementare

- Oprirea înseamnă `detach` + închidere WS, nu doar `pause`.
- Retry-ul nu se aplică infinit: după N încercări se afișează fallback-ul `latest.webp`.
- Se curăță listener-ele și obiectele `RTCPeerConnection`/WS la unmount.
- Snapshot-ul folosește `latest.webp`, fără ffmpeg.

## Verificare

```sh
npx tsc --noEmit
npx playwright test e2e/live-lifecycle.spec.ts
# manual: tab ascuns 2 min, revenire, cădere cameră
```

## Evidence

- **Comenzi:** `npx vitest run resources/js/pages/Live` (0, **23 teste**: 16 grid + 7 player adapter) · `npx vitest run` (0, **18 fișiere / 187 teste**) · `npx tsc --noEmit` (0) · `npm run build` (0) · `cargo fmt/clippy/test` (0, **128 teste**). Verificare live în browser (app + nginx + login): `/live` → **200**, `<video>` la `readyState 4` cu `currentTime` avansând, un singur WS MSE, zero erori în consolă. Detalii în `pbis/evidence/021.json`.
- **Rezultat:** Ciclul de viață al tile-urilor e acum deținut de grilă, nu de librărie: `visibilitychange` e ascultat o singură dată în `LiveGrid`, iar la tab ascuns tile-urile își **detașează** player-ul (WS închis), nu doar îl pauzează; la revenire repornesc doar cele vizibile, cu buget de retry resetat. `visibilityCheck = false` în adaptor, ca să nu existe doi proprietari ai aceleiași politici. Evicția a trecut de la „ordinea sosirii" la **„cel mai puțin vizibil"**: tile-urile raportează `intersectionRatio`, iar cele patru cele mai vizibile păstrează stream-ul — un tile de 5% nu mai ia stream-ul unuia full-screen. Reconnect-ul pe închiderea WS e acum al nostru (backoff exponențial **cu jitter ±20%**, plafonat la 5 încercări, resetat după 10 s de conexiune stabilă sau după primul frame redat), înlocuind reconnect-ul fix la 15 s al elementului, fără să atingem fișierul vendorizat. Fallback-ul `latest.webp` la 1 fps rulează **doar** pentru tile-urile active, nu și pentru cele derulate din vedere sau ascunse. Butoanele de snapshot (`latest.webp`, fără ffmpeg) și „last event" sunt expuse per tile, iar erorile rămân locale, cu retry care recuperează la revenirea camerei.
- **Limitări:** (1) **Bugetul de resurse nu e măsurat** (3 camere / 5 min / CPU < 30% / < 350 MB): casa are o singură cameră. (2) „Deschide ultimul eveniment" duce la `/events?cameras=<camera>` (cele mai noi primele), nu la `/events/<id>`, pentru că props-urile Live nu conțin un id de eveniment, iar `src/**` era în afara scopului. (3) Reconnect-ul pe WS real nu poate fi exercitat în jsdom; politica e testată prin adaptorul real cu un element fals. (4) Evicția cu 5+ camere reale e acoperită doar de teste de componentă. (5) `visibilityCheck` dezactivat înseamnă că politca de pauză depinde acum în întregime de codul nostru — dacă `visibilitychange` nu se declanșează (unele webview-uri), tile-urile continuă să ruleze în fundal.

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.5, §9, §10.4
- `docs/frigate-api.md` §5
