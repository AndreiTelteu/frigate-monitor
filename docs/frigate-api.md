# Frigate HTTP API — referință pentru Frigate Monitor

Consolidat din documentația oficială și din sursa Frigate (`dev`, ≈ 0.18), la 2026-12-05.
Țintă: **Frigate 0.18** (singura versiune suportată în v1). Bază: `http://<frigate>:5000/api`. Toate timpurile sunt **unix seconds** (float), nu milisecunde.

> Verifică `GET /api/version` la boot. Dacă nu e `0.18.x`, afișează un avertisment clar — nu presupune capabilități din alte versiuni.
> Endpoint-urile marcate ⚠️ sunt cele esențiale pentru seek exact și sunt garantate în 0.18.

---

## 1. Autentificare

| Metodă | Rută | Note |
|---|---|---|
| POST | `/api/login` | body `{ "user": "...", "password": "..." }` → setează cookie JWT `frigate_token` |
| POST | `/api/logout` | invalidează sesiunea |
| — | — | endpoint-urile „any authenticated user" acceptă cookie-ul sau `Authorization: Bearer <jwt>` |

Recomandare: serverul aplicației face login, păstrează JWT-ul într-un cookie HttpOnly cu `Path=/frigate`, iar nginx îl forwardează. Browserul nu vede token-ul.

> `Path=/frigate` acoperă toate cele trei prefixe proxy: `/frigate/api/*`, `/frigate/vod/*` (HLS) și `/frigate/live/*` (WebSocket). Un singur cookie, zero token în JS.

---

## 2. Evenimente

### 2.1 `GET /api/events`

Cea mai importantă rută. Fără `limit`, returnează 100.

| Param | Tip | Default | Semnificație |
|---|---|---|---|
| `camera` | str | `all` | legacy, o singură cameră |
| `cameras` | str | `all` | listă comma-separated; se intersectează cu camerele permise |
| `label` | str | `all` | legacy |
| `labels` | str | `all` | listă comma-separated |
| `sub_label` | str | `all` | legacy |
| `sub_labels` | str | `all` | listă; `None` prinde sub_label null; potrivire pe sub-label compus |
| `attributes` | str | `all` | căutare în `data` (clasificare custom) |
| `zone` / `zones` | str | `all` | listă; evenimentele cu mai multe zone se potrivesc dacă oricare |
| `limit` | int | `100` | fără limită superioară impusă, dar 100 e sănătos |
| `offset` | int ≥ 0 | `0` | paginare |
| `after` | float | — | `start_time > after` |
| `before` | float | — | `start_time < before` |
| `time_range` | str | `00:00,24:00` | `HH:MM,HH:MM` în timezone-ul dat |
| `timezone` | str | `UTC` | ex. `Europe/Bucharest`; afectează `time_range` |
| `has_clip` | 0/1 | — | |
| `has_snapshot` | 0/1 | — | |
| `in_progress` | 0/1 | — | `end_time IS NULL` |
| `min_score` / `max_score` | float | — | pe `data.score` |
| `min_speed` / `max_speed` | float | — | pe `data.average_estimated_speed` |
| `min_length` / `max_length` | float | — | secunde (`end_time - start_time`) |
| `recognized_license_plate` | str | `all` | listă; valoare care începe cu `^` sau conține `.[]?+*` = regex |
| `is_submitted` | 0/1 | — | trimis la Frigate+ |
| `event_id` | str | — | filtrează pe un id |
| `sort` | str | `date_desc` | `date_asc`, `date_desc`, `score_asc`, `score_desc`, `speed_asc`, `speed_desc` |
| `include_thumbnails` | 0/1 | `1` | **deprecat**, fără efect; folosește endpoint-ul de thumbnail |

Observații de implementare:

- `camera`/`label`/`zone` sunt legacy; trimite doar variantele la plural.
- `cameras=all` este filtrat automat la camerele permise de token.
- Dacă `cameras` conține doar camere nepermise → `[]`, nu eroare.
- Sortarea pe `score`/`speed` adaugă tiebreaker pe `id` (paginare stabilă).
- Nu există `total`; pentru numărători folosește `/api/events/summary`.

### 2.2 Răspuns (listă)

Ruta întoarce direct coloanele selectate (nu `EventResponse` complet):

```json
[{
  "id": "1733428800.123456-abcdef",
  "camera": "front",
  "label": "person",
  "zones": ["driveway"],
  "start_time": 1733428800.12,
  "end_time": 1733428812.4,
  "has_clip": true,
  "has_snapshot": true,
  "plus_id": null,
  "sub_label": null,
  "top_score": 0.87,
  "false_positive": false,
  "box": [0.41, 0.32, 0.53, 0.71],
  "data": {
    "score": 0.81,
    "top_score": 0.87,
    "description": "a person walking",
    "average_estimated_speed": 1.2,
    "velocity_angle": -12.4,
    "path_data": [[1733428801.0, 0.42, 0.33], [1733428802.0, 0.44, 0.34]],
    "recognized_license_plate": "B123XYZ",
    "attributes": { "car_color": "red" }
  }
}]
```

`end_time: null` = eveniment în curs. `data` poate lipsi pe evenimente foarte vechi.

### 2.3 `GET /api/events/{id}`

Rândul complet din DB (inclusiv `model_hash`, `detector_type`, `model_type`). Tratează câmpurile necunoscute ca passthrough; nu te baza pe ele în UI.

### 2.4 `GET /api/events/summary?timezone=Europe/Bucharest`

Agregare pe zi × cameră × label × sub_label × zone:

```json
[{ "camera":"front", "label":"person", "sub_label":null, "zones":["driveway"],
   "day":"2026-12-04", "count": 42, "data": {...} }]
```

Perfect pentru calendar/heatmap fără a încărca evenimente.

### 2.5 `GET /api/events/explore?limit=10`

Ultimele `limit` evenimente pentru fiecare label + `event_count`. Bun pentru pagina „Explore".

### 2.6 `GET /api/events/search?...`

⚠️ Necesită semantic search activat; altfel `400`. Nu baza MVP-ul pe el — caută local în cache.

### 2.7 `GET /api/event_ids?ids=a,b,c`

Hidratare batch după id-uri (util la reconciliere).

### 2.8 Mutații (nu le expune browserului)

`DELETE /events/{id}`, `POST /events/{id}/retain`, `POST /events/{id}/sub_label`, `POST /events/{id}/description`, `POST /events/{id}/plus`, etc. Necesită rol admin. Proxy-ul nostru permite doar `GET`/`HEAD`.

---

## 3. Media

JSON, imagini, thumbnails și mapping-ul VOD stau sub `/api`. **Playlist-urile și segmentele HLS stau la rădăcină, sub `/vod/`** — nu sub `/api/vod/`. `/api/vod/...` întoarce doar mapping-ul JSON folosit de nginx-vod (vezi §4.5); dacă ceri `/api/vod/.../master.m3u8` primești eroare, nu un playlist.

| Scop | Rută |
|---|---|
| Thumbnail | `GET /events/{id}/thumbnail.{jpg\|png\|webp}?format=ios\|android&max_cache_age=2592000` |
| Snapshot | `GET /events/{id}/snapshot.jpg?bbox=&crop=&height=&quality=&timestamp=` |
| Snapshot curat (fără overlay) | `GET /events/{id}/snapshot-clean.webp` |
| Clip eveniment (progresiv) | `GET /events/{id}/clip.mp4?padding=3` |
| GIF preview | `GET /events/{id}/preview.gif` |
| HLS eveniment | `GET /vod/event/{id}/master.m3u8?padding=5` |
| HLS interval | `GET /vod/{camera}/start/{s}/end/{e}/master.m3u8?force_discontinuity=false` |
| HLS interval, stream fixat | `GET /vod/{camera}/{main\|sub}/start/{s}/end/{e}/master.m3u8` — **404 pe 0.18.4**, se probează și se revine la ruta nefixată (măsurat 2026-12-07) |
| HLS interval cu discontinuitate forțată | `GET /vod/clip/{camera}/start/{s}/end/{e}/master.m3u8` |
| MP4 interval (progresiv) | `GET /{camera}/start/{s}/end/{e}/clip.mp4` |
| Preview MP4 (low-res) | `GET /{camera}/start/{s}/end/{e}/preview.mp4` |
| Preview GIF | `GET /{camera}/start/{s}/end/{e}/preview.gif` |
| Cadru la timp | `GET /{camera}/recordings/{ts}/snapshot.jpg?height=160` |
| Ultimul cadru | `GET /{camera}/latest.webp?height=&quality=` |
| Thumbnail preview cache | `GET /preview/{file_name}/thumbnail.{jpg\|webp}` |

Note:

- HLS-ul e servit de **nginx-vod** (Frigate își are propriul nginx). Segmentele vin ca fMP4 + playlist, cu `sendfile`; `Range` funcționează nativ pe fișierele statice (`/vod/`, `/clips/`, `/cache/`).
- `padding` extinde intervalul înainte/după eveniment (secunde).
- `clip.mp4` generează la cerere un remux ffmpeg (`concat` + `-c copy`) și îl trimite **chunked, fără `Content-Length`**: nu e seekable, primul byte poate întârzia, iar clientul nu poate sări înainte. Folosit doar pentru download/debug; seek-ul se face exclusiv prin HLS.
- Safari/iOS: folosește HLS; documentația Frigate spune explicit că mp4 progresiv nu e fiabil acolo. Preferă hls.js (MSE/ManagedMediaSource) și lasă HLS-ul nativ doar ca fallback — seek-ul nativ pe VOD e imprecis.
- `snapshot.jpg` și `thumbnail` au `Cache-Control: private, max-age=31536000` pentru evenimente încheiate → browserul cache-uiește bine. Pentru evenimente în curs: `no-store`.
- `snapshot.jpg` întoarce headerul `X-Frame-Time` — util pentru a verifica alinierea seek-ului în testele de acceptance.
- HLS-ul e limitat la **1080 clips** per manifest (vezi §4.5).

---

## 4. Înregistrări & coverage (cheia pentru seek)

### 4.1 `GET /api/{camera}/recordings/coverage?after=<s>&before=<e>&timelines=true` — **absentă pe 0.18.4** ❌

> **Măsurat 2026-12-07** pe `0.18.4-e078001` (`http://cogealac.nvr:5000`): ruta întoarce
> **404** și **nu apare** în `/api/openapi.json`. Documentația 0.18 o descrie, build-ul nu o are.
> Nu se tratează ca dependență: se probează o dată, iar dacă lipsește se derivează (mai jos).

Forma documentată (utilă doar pe un build care o expune — 0.19+):

```json
{
  "spans": [
    { "start_time": 1733426400.0, "end_time": 1733429880.0, "streams": ["main"] },
    { "start_time": 1733429880.0, "end_time": 1733430600.0, "streams": ["sub"] }
  ],
  "codecs_compatible": true,
  "streams": {
    "main": { "video_codec": "h264", "has_audio": true,  "audio_codec": "aac", "audio_rate": 48000, "bitrate": 4194304 },
    "sub":  { "video_codec": "h264", "has_audio": false, "audio_codec": null,  "audio_rate": null,  "bitrate": 524288 }
  },
  "timelines": {
    "auto": [ { "start_time": 1733426400.0, "end_time": 1733426404.0, "duration": 4100 } ],
    "main": [ ... ],
    "sub":  [ ... ]
  }
}
```

- `spans` = acoperire continuă, cu ce stream există (`main`, `sub`, ambele).
- `timelines.auto` = **realizarea exactă** a manifestului `/vod/...` (aceleași tăieturi pe keyframe). `duration` e în **milisecunde** și include lead-in-ul de keyframe; un clip sărit are `duration: 0`.
- `codecs_compatible=false` (mai multe codecuri video în interval) → manifestul devine `discontinuity`.

#### Derivarea suportată pe 0.18.4 (segmente + duratele playlistului)

```text
GET /api/{camera}/recordings?after=<s>&before=<e>   → segmente (start_time, end_time, duration)
GET /vod/{camera}/start/<s>/end/<e>/index-v1.m3u8   → duratele reale (#EXTINF, secunde)
```

Cele două liste descriu aceleași fișiere: nginx-vod concatenează **fișiere întregi** de
înregistrare, iar un segment HLS poate înghiți primul fișier parțial plus următorul fișier
întreg. Derivarea aliniază de la lista de fișiere: `segments.len() - extinf.len()` fișiere intră
în primul segment HLS; duratele lor (din API, rotunjite la ms) se scad din primul `#EXTINF`, iar
restul se mapează 1:1. Rezultatul are `Σ clip.duration == Σ #EXTINF` exact și fiecare clip
începe la keyframe-ul de fișier, deci `leadIn ≈ 0` pentru timeline-urile derivate.

- API-ul răspunde cu `"source": "segments"` (sau `"coverage"` pe un build care are ruta), deci
  playerul nu ramifică după versiune.
- `GET /vod/curte/start/1796379480/end/1796379660/index-v1.m3u8` are 18 `#EXTINF` și
  `GET /api/curte/recordings?after=1796379480&before=1796379660` are 19 segmente:
  `#EXTINF[0] = 11.987 s = 1.665 s (coada primului fișier) + 10.322 s (al doilea fișier)`.

Mapare (fără drift):

```ts
const wallMs = (c) => (c.end_time - c.start_time) * 1000;
const leadIn = (c) => c.duration - wallMs(c);

export function manifestTime(clips, t) {
  let acc = 0;
  for (const c of clips) {
    if (c.duration <= 0) continue;         // clip sărit din manifest
    if (t >= c.end_time) { acc += c.duration; continue; }
    if (t < c.start_time) return acc;
    return acc + leadIn(c) + (t - c.start_time) * 1000;
  }
  return acc;
}

export function wallTime(clips, m) {
  let acc = 0;
  for (const c of clips) {
    if (c.duration <= 0) continue;
    if (m >= acc + c.duration) { acc += c.duration; continue; }
    return c.start_time + (m - acc - leadIn(c)) / 1000;
  }
  const last = [...clips].reverse().find((c) => c.duration > 0);
  return last ? last.end_time : 0;
}
```

> Guard-ul `duration <= 0` nu e cosmetic: un clip sărit are `duration: 0` dar `start_time`/`end_time` reale, deci `leadIn` ar deveni negativ și ai sări înapoi în playlist. Se ignoră complet.

Proprietate de testat: `wallTime(manifestTime(t)) ≈ t` pentru orice `t` într-un clip (toleranță < 1 ms matematic, < 1 cadru practic).

### 4.2 `GET /api/{camera}/recordings/summary?timezone=Europe/Bucharest`

Per zi și oră: `motion`, `objects`, `duration` (secunde), `events`, `sub_only`. Ideal pentru bara de disponibilitate pe zi. Orele acoperite doar de `sub` apar cu `sub_only: true`.

```json
[{ "day":"2026-12-04", "events": 128,
   "hours": [{ "hour":"14", "motion": 2310, "objects": 980, "duration": 3595, "events": 12 }] }]
```

Varianta fără cameră, `GET /api/recordings/summary?timezone=...`, întoarce doar `{ "2026-12-04": true, ... }` — suficient pentru calendarul de zile cu înregistrări.

### 4.3 `GET /api/recordings/unavailable?after=&before=&scale=&cameras=` — **500 pe 0.18.4** ❌

> **Măsurat 2026-12-07**: `GET /api/recordings/unavailable?cameras=curte` întoarce **500**.
> Gap-urile nu pot veni de aici.

Pe build-ul curent, gap-urile se derivează din discontinuitățile dintre segmentele consecutive
ale aceleiași camere: dacă `next.start_time - prev.end_time > 2 s`, intervalul e raportat ca
`unavailable`; capetele ferestrei cerute care nu sunt acoperite se adaugă la fel. Suprapunerile
de 0,3–1 s dintre fișiere sunt normale și nu produc gap-uri.

Forma documentată (build-uri care o expun): listă de gap-uri `{ start_time, end_time }`,
aliniați la `scale` în secunde.

### 4.4 `GET /api/{camera}/recordings?after=&before=`

Segmente `main` brute (`id`, `start_time`, `end_time`, `segment_size`, `motion`, `objects`, `duration`) — **singura sursă de timeline care merge pe 0.18.4** (vezi §4.1). Fără `stream_type` în răspuns. `duration` e durata media a fișierului, în secunde; segmentele se pot suprapune cu ~0,3 s la graniță și pot include un segment care începe după `before`, deci se filtrează explicit pe `start_time < before && end_time > after`.

### 4.5 Mapping-ul VOD (JSON) — **400 pe 0.18.4** ❌

> **Măsurat 2026-12-07**: `GET /api/vod/event/{id}` și
> `GET /api/vod/{camera}/start/{s}/end/{e}` întorc **400** de la nginx-vod, cu sau fără
> `Accept: application/json` și cu sau fără parametrii `start`/`end`. Nu e utilizabil.

Mapping-ul rămâne documentat pentru build-uri viitoare; sursa de durate folosită acum este
`#EXTINF` din playlistul HLS real (`/vod/.../index-v1.m3u8`), care e produs de același
`plan_clip`:

```json
{
  "cache": true,
  "discontinuity": false,
  "consistentSequenceMediaInfo": true,
  "durations": [10000, 10000, 8240],
  "sequences": [{ "clips": [
    { "type": "source", "path": "/media/frigate/recordings/...", "clipFrom": 0,
      "firstKeyFrameOffset": 0, "keyFrameDurations": [2000, 2000, ...] }
  ]}]
}
```

- `durations[i]` = câte ms de media servește clipul `i` — **inclusiv lead-in-ul de keyframe**; `Σ durations` = durata playlistului.
- Produs de același `plan_clip` ca `timelines.auto` din `coverage` și ca `#EXTINF`-urile playlistului, deci cele trei trebuie să coincidă. Pe 0.18.4 se compară `#EXTINF` cu segmentele, fiindcă mapping-ul JSON nu răspunde.
- `discontinuity: true` + `initialClipIndex: 1` apar când intervalul amestecă codecuri/stream-uri → `EXT-X-MAP` per clip.
- Ruta pinned `/vod/{camera}/{main|sub}/start/...` întoarce **404** pe 0.18.4 (măsurat 2026-12-07); clientul o probează o dată și revine la `/vod/{camera}/start/...`.
- limită hard: **1080 clips** per manifest (`NGINX_VOD_MAX_CLIPS`). Cu segmente de 10 s ≈ 3 h; cererile mai lungi eșuează. De aceea playerul cere ferestre de 1–2 h.

---

## 5. Live (go2rtc)

Frigate include go2rtc pe `:1984`, dar nginx-ul propriu expune totul pe portul 5000. Folosim exclusiv rutele de acolo (nu `:1984` direct).

| Scop | Rută (prin Frigate) | Note |
|---|---|---|
| Lista stream-urilor | `GET /api/go2rtc/streams` | nume + producători |
| Un stream | `GET /api/go2rtc/streams/{name}` | validare acces per cameră |
| Bitrate | `GET /api/go2rtc/streams/{name}/bitrate` | măsurătoare câteva secunde |
| MSE (WebSocket) | `GET /live/mse/api/ws?src={camera}` | ~0.3–1 s, implicit |
| WebRTC (WebSocket) | `GET /live/webrtc/api/ws?src={camera}` | ~0.2 s, cere UDP/TCP 8555 |
| Semnalizare WebRTC | `POST /api/go2rtc/webrtc?src={camera}` | folosit de clientul WebRTC |
| Player gata făcut | `GET /live/webrtc/webrtc.html?src={camera}` | debug |
| MJPEG | `GET /api/{camera}` | CPU mare, **nu** pentru dashboard |

Note:

- `video-rtc.js` (din go2rtc, MIT) știe MSE și WebRTC; îl bundle-uim, nu îl încărcăm de pe CDN.
- cookie-ul `frigate_token` trebuie trimis și pe `/live/*`; proxy-ul nostru e sub `/frigate/live/`, iar `Path=/frigate` acoperă prefixul.
- WebSocket handshake e `GET`, deci `limit_except GET` nu îl blochează; trebuie `Upgrade` + `Connection: upgrade` (`map $http_upgrade`).
- WebRTC are nevoie și de `POST /api/go2rtc/webrtc` (semnalizare) — singurul POST pe care îl permitem prin proxy; dacă rămâi pe MSE, poți bloca toate POST-urile.
- H.265: Chrome/Firefox nu decodează → definești un stream transcodat în go2rtc sau folosești sub-stream-ul H.264.
- autoplay cu sunet e blocat de browser → pornește mut, unmute la click.
- `src` poate fi și un stream go2rtc care nu e cameră (ex. `camera_main`); validează numele înainte de a-l trimite în UI.

---

## 6. Alte rute utile

| Rută | Conținut |
|---|---|
| `GET /api/version` | versiunea Frigate (feature detection) |
| `GET /api/config` | config complet: camere, zone, labels, snapshots, record |
| `GET /api/stats` | metrici runtime |
| `GET /api/events/summary` | agregări evenimente pe zi |
| `GET /api/recordings/storage` | usage per cameră (admin) |

`/api/config` poate fi mare (zeci–sute KB). Cache-uiește-l 60 s în server și extrage doar ce trebuie (camere, zone, labels).

---

## 7. Rețetă de sync

```text
bootstrap:
  version  = GET /version
  config   = GET /config                      # camere, zone, labels
  backfill: pentru fiecare fereastră de 24h din [acum - retenție, acum]:
      GET /events?after=w.start&before=w.end&limit=100&sort=date_asc&offset=0,100,...
      upsert după id

incremental (15–30 s):
  GET /events?after=<max(start_time) - 60>&limit=100&sort=date_asc
  upsert după id

reconciliere (1 h):
  GET /events?after=<acum - 24h>&limit=100&sort=date_asc (paginat)
  upsert; marchează dispărute (opțional)

opțional:
  GET /events/summary?timezone=...            # badge-uri/calendar
```

Reguli:

- upsert idempotent pe `id` (id-ul Frigate e stabil);
- nu șterge local evenimente doar pentru că nu apar într-o fereastră;
- păstrează `updated_at` local pentru debugging;
- limitează concurența la 2–3 request-uri către Frigate.

---

## 8. Capcane

1. **`include_thumbnails` e deprecat** — thumbnail-ul se ia din endpoint dedicat. Nu te aștepta la `thumbnail` în lista de evenimente.
2. **`limit` nu e plafonat de server**, dar 100–200 e limita rezonabilă (răspunsul conține `path_data`, care poate fi mare).
3. **`time_range` depinde de `timezone`** — trimite `Europe/Bucharest` explicit; altfel filtrezi în UTC.
4. **`sort=score_*`/`speed_*`** poate avea valori lipsă; serverul sortează, dar `null` se comportă diferit între versiuni.
5. **`after`/`before` se aplică pe `start_time`**, nu pe `end_time`. Un eveniment care începe înainte de fereastră și se termină în ea nu apare.
6. **`in_progress`** = `end_time IS NULL`; `has_clip` poate fi `false` pentru evenimente în curs.
7. **HLS** nu e disponibil dacă `record.enabled` e oprit; atunci doar `clip.mp4` (dacă `clips.enabled`) sau nimic.
8. **`/vod` vs `/api/vod`** — playlist-urile și segmentele HLS sunt la `/vod/...` (nginx-vod), iar `/api/vod/...` e doar mapping-ul JSON. Ceri `master.m3u8` de sub `/api/vod/` și primești eroare, nu video.
9. **`X-Accel-Redirect`** — Frigate servește preview-urile prin redirect intern către nginx-ul propriu; funcționează doar dacă nu tai headerele la proxy.
10. **Auth** — cookie-ul JWT poate expira în timpul redării; tratează `401` pe segmente cu un refresh + retry, nu cu reload de pagină.
11. **Range** — funcționează pe fișierele statice servite de nginx-vod (`/vod/`, `/clips/`, `/cache/`). `clip.mp4` e un remux ffmpeg trimis chunked, fără `Content-Length` — **nu** e seekable.
12. **WebSocket** — fără `Upgrade` + `Connection: upgrade`, `/live/mse/api/ws` întoarce 400; verifică și cookie-ul pe `/live/*`.
13. **H.265** — browserul nu decodează; „stream pornește" nu înseamnă „se vede". Detectează codecul și oferă transcodare/sub-stream.
14. **`time_range` peste miezul nopții** — `20:00,06:00` e tratat cu `OR` de Frigate; altfel obții intervalul greșit.
15. **`/api/recordings/unavailable`** — e pentru mai multe camere și `scale` e în secunde; nu îl confunda cu un endpoint per cameră.
16. **Limita de 1080 clips per manifest** — un manifest cu prea multe fișiere de înregistrare eșuează (500). Cu segmente de 10 s ≈ 3 h; cere ferestre de 1–2 h.
17. **Amestec `main`/`sub`** — dacă intervalul nu e acoperit continuu de un singur stream, manifestul devine `discontinuity` (un `EXT-X-MAP` per clip). Preferă ruta pinned `/vod/{camera}/main/...`.

---

## 9. Exemple curl

```bash
# ultimele 50 evenimente cu clip, pe 2 camere
curl -s -b "frigate_token=$JWT" \
  "http://frigate:5000/api/events?cameras=front,garage&label=person&has_clip=1&limit=50&sort=date_desc"

# interval dintr-o zi, în timezone local
curl -s -b "frigate_token=$JWT" \
  "http://frigate:5000/api/events?after=1733426400&before=1733512800&limit=100&sort=date_asc&timezone=Europe/Bucharest"

# coverage + timeline real pentru 2 ore
curl -s -b "frigate_token=$JWT" \
  "http://frigate:5000/api/front/recordings/coverage?after=1733426400&before=1733433600&timelines=true"

# mapping-ul HLS (JSON) pentru același interval — sursa exactă a timpilor
curl -s -b "frigate_token=$JWT" \
  "http://frigate:5000/api/vod/front/start/1733426400/end/1733433600"

# player HLS (rădăcină, NU /api/vod)
# http://frigate:5000/vod/front/start/1733426400/end/1733433600/master.m3u8
# http://frigate:5000/vod/event/1733426400.123456-abc123/master.m3u8?padding=5

# live: stream-uri go2rtc + un cadru
curl -s -b "frigate_token=$JWT" "http://frigate:5000/api/go2rtc/streams"
curl -s -o latest.webp "http://frigate:5000/api/front/latest.webp?height=720"

# MSE / WebRTC (WebSocket, nu merge cu curl normal)
# ws://frigate:5000/live/mse/api/ws?src=front
# ws://frigate:5000/live/webrtc/api/ws?src=front
```

---

## 10. Matrice de capabilități — Frigate 0.18

Țintă unică: **0.18**. Coloanele pentru versiuni vechi au fost eliminate intenționat — nu construim fallback-uri pentru ele.

| Capabilitate | Endpoint | În 0.18.4 | Folosit în |
|---|---|---|---|
| Liste de filtre | `/events?cameras=&labels=&zones=` (plural) | ✔ | filtre |
| Thumbnail în listă | — (nu există) | ✖ | folosim endpoint dedicat |
| Thumbnail | `/events/{id}/thumbnail.webp` | ✔ | grid, markeri |
| VOD pe interval | `/vod/{camera}/start/{s}/end/{e}/master.m3u8` | ✔ | player |
| VOD pinned per stream | `/vod/{camera}/{main\|sub}/start/.../end/...` | ✖ (404, măsurat 2026-12-07) | fallback pe ruta nefixată |
| VOD pe eveniment | `/vod/event/{id}/master.m3u8?padding=5` | ✔ | detaliu |
| Coverage + timeline real | `/{camera}/recordings/coverage?timelines=true` | ✖ (404, absent din OpenAPI) | se derivează din segmente + `#EXTINF` |
| Duratele playlistului | `/vod/{camera}/start/.../end/.../index-v1.m3u8` (`#EXTINF`) | ✔ | seek exact |
| Camere fără înregistrare | `/recordings/unavailable` | ✖ (500, măsurat 2026-12-07) | gap-uri din discontinuități de segmente |
| Preview cache | `/preview/{file}/thumbnail.{jpg\|webp}` | ✔ | scrubber |
| Stream-uri go2rtc | `/api/go2rtc/streams[/{name}]` | ✔ | live |
| MSE | `/live/mse/api/ws?src={camera}` | ✔ | live (implicit) |
| WebRTC | `/live/webrtc/api/ws?src={camera}` | ✔ | live (opțional) |
| Bitrate stream | `/api/go2rtc/streams/{name}/bitrate` | ✔ | badge latență/calitate |

Ce **nu** există și trebuie compensat în aplicație:

- căutare text pe evenimente → FTS local în Postgres;
- paginare cu cursor → offset local (sau keyset pe `(start_time, id)`);
- note/tag-uri/saved views → tabele proprii;
- noțiunea de „evenimente apropiate" → merge de intervale în client/server;
- progres de sync → stare locală + SSE.

Dacă `GET /api/version` nu începe cu `0.18`, aplicația afișează un banner de incompatibilitate. Funcțiile de seek și timeline **nu** depind de `coverage/timelines`: pe 0.18.4 se derivează din segmente + `#EXTINF` (§4.1), iar pe un build care expune coverage se folosește coverage-ul; răspunsul are `source` ca să spună care e sursa.

---

## 11. Referințe

- Evenimente: <https://docs.frigate.video/integrations/api/events-events-get>
- Live / go2rtc: <https://docs.frigate.video/configuration/live>
- Restream: <https://docs.frigate.video/configuration/restream>
- Sursă: `frigate/api/event.py`, `frigate/api/media.py`, `frigate/api/record.py`, `frigate/api/camera.py`, `frigate/api/app.py`, `frigate/util/recording_coverage.py`
- nginx-vod-module (HLS, `vod_*`): <https://github.com/kaltura/nginx-vod-module>
- go2rtc (MSE/WebRTC, `video-rtc.js`): <https://github.com/AlexxIT/go2rtc>
