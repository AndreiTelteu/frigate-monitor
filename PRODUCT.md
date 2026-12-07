# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Members of one household, mostly non-technical beginners, opening the app on their phones. Their two jobs, roughly equal in weight: (1) find out what happened ("who came, did the package arrive") and watch the clip; (2) open the cameras live to see what is happening right now. A single admin (the owner) also sets the system up and tunes it; the others never need to.

## Product Purpose

A review-first interface for a household's Frigate NVR (Frigate 0.18). It makes events and live cameras easy to reach and watch without knowing anything about Frigate. Success: a first-time family member opens it on a phone and watches the right clip or live camera in a few taps, with no explanation.

## Positioning

Not a copy of Frigate's UI. A local, fast index of events (Postgres) with exact-to-the-frame seek, one continuous HLS timeline across nearby events, and low-latency live view through go2rtc. This redesign adds a beginner-first, phone-first layer on top of that engine.

## Operating Context

Single-household install, reached over a VPN overlay (Netbird) behind nginx, same origin. Used mostly on phones, often one-handed and briefly, sometimes on a bad connection. Frigate or the sync worker may be down; cached events must stay reachable.

## Capabilities and Constraints

- Stack is fixed: Laravel for Rust + Inertia + SolidJS + TypeScript + Tailwind v4. Use only Inertia's stable core (`Link`, `router`, `usePage`, `usePoll`). No React.
- Existing pages: Events (list + filters + saved views), Event detail (player, review modes, speed, prev/next, scrubber), Timeline, Live (go2rtc grid), Settings, Login, About.
- Media and live are served by nginx/go2rtc, not Rust; the player and the Frigate client logic stay as they are.
- Dark theme only today; RO and EN both supported (`resources/js/i18n/`).
- Redesign changes presentation, information hierarchy, and copy. It must not break existing behavior or tests.

## Brand Commitments

Name stays "Frigate Monitor". Romanian is the primary language (default RO); the RO/EN switch is kept but moved out of the main path.

## Evidence on Hand

Desktop and mobile screenshots of the current UI in `docs/screenshots/`. Real event data and thumbnails exist (225 events in the current instance). No user research, testimonials, or analytics.

## Product Principles

1. One obvious next step per screen; a beginner never has to choose between equally weighted options.
2. Phone first: thumb-reachable primary actions, large touch targets, one-handed use.
3. Plain language over Frigate jargon (what happened, where, when), in Romanian first.
4. Advanced controls (filters, review modes, speeds, saved views, keyboard hints, URLs) exist but stay out of the beginner's way.
5. Degradation is explained in plain words, never raw error strings.

## Accessibility & Inclusion

Large tap targets, readable text sizes on small screens, color never the only signal, reduced-motion respected (already global), keyboard and screen-reader support retained.
