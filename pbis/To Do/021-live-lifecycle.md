---
id: "021"
title: "Ciclu de viață live: lazy, visibility, audio, retry"
status: "To Do"
depends_on: ["020"]
owner: null
started_at: null
completed_at: null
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

- [ ] Tab ascuns → toate stream-urile se opresc; la revenire repornesc automat cele vizibile.
- [ ] Maximum 4 stream-uri simultan; evicție pe cel mai puțin vizibil când apare al 5-lea.
- [ ] Un singur audio activ; selectarea audio pe un tile îl mută pe celelalte.
- [ ] Reconnect la închiderea WS cu backoff exponențial + jitter, plafonat; fără storm de reconnect.
- [ ] Buton snapshot (`latest.webp`) și „deschide ultimul eveniment" pentru cameră.
- [ ] Eroare per tile afișată local; retry reușește la revenirea camerei.
- [ ] Buget: 3 camere 5 min → CPU browser < 30%, fără dropped frames; tab 30 min → < 350 MB.
- [ ] Teste: `visibilitychange`, evicție, reconnect, audio unic.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.5, §9, §10.4
- `docs/frigate-api.md` §5
