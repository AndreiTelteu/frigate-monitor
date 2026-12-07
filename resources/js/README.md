# Frontend conventions

SolidJS + Inertia v3 (`inertia-adapter-solid`) + Laravel for Rust. React is not used.

## Solid rules (enforced in review)

- **Never destructure props.** `props.foo` must stay a property access, otherwise reactivity is
  lost. Split props when a component needs to rest-spread the rest:
  `const [local, rest] = splitProps(props, ['class', 'children']);` — `splitProps` keeps the
  getters intact; `const { class } = props` does not.
- Signals and stores stay **local** to the page or component (`createSignal`, `createStore`).
  There is no global store library; pass data down through props or Inertia page props.
- Do not wrap reactive expressions in functions passed to components unless the component
  calls them; prefer JSX expressions so Solid tracks them.
- The adapter is used through its stable core only: `Link`, `router`, `usePage`, `usePoll`.
  No `Deferred`, `InfiniteScroll` or `merge`.

## Design tokens

`resources/css/app.css` is the **single** Tailwind v4 entry point (`@import 'tailwindcss'`), so
the design tokens live there too — not in a second `resources/js/styles/app.css`. One pipeline,
one import, no duplicated `@theme` block.

Tokens are declared in `@theme`, which both emits CSS custom properties and generates utilities:

| Namespace | Examples |
| --- | --- |
| surface / text | `bg-canvas`, `bg-surface`, `bg-surface-raised`, `border-line`, `text-fg`, `text-fg-muted` |
| status | `text-accent`, `bg-danger`, `border-warning/40`, `bg-success/15` |
| object labels | `text-label-person`, `bg-label-car`, `--color-label-license_plate` |
| layout | `px-gutter`, `rounded-control`, `rounded-panel`, `rounded-pill`, `text-2xs`, `font-mono` |
| elevation | `shadow-panel`, `shadow-popover` |

Dark is the default and the only theme (`color-scheme: dark`). Prefer token utilities over raw
palette classes (`bg-slate-900`) in new components. A single global
`@media (prefers-reduced-motion: reduce)` block neutralises transitions and animations.

## Object label colours

Frigate labels map to tokens in one module: `resources/js/lib/labels.ts`. Timeline, grid and any
other feature must import `labelStyle`, `labelColor`, `labelDisplayName` or the `LabelBadge`
primitive instead of keeping their own `person: '#...'` map. Unknown labels fall back to
`--color-label-other`, so new Frigate labels never break the UI. To add a colour, add the token in
`app.css` and the mapping in `labels.ts` — nowhere else.

## Primitives

`resources/js/components/ui/`: `Button`, `Input`, `Select`, `Dialog`, `Toast`, `Skeleton`,
`Badge`, `LabelBadge`, `EmptyState`, `ErrorState`. They are small and local; do not add a heavy UI
library.

- Every primitive accepts `class` (merged after its own classes via `lib/classes.ts`) and spreads
  unknown props, so ARIA attributes and event handlers pass through.
- Interactive primitives show a `focus-visible` ring; the CSS base layer also gives every
  focused element an outline.
- `Dialog` is a controlled native `<dialog>`: the caller owns the `open` signal and `onClose`.
- `Toast` paints and announces one item; the page owns the list and the timers. No toast store.
- `EmptyState` defaults to `role="status"`, `ErrorState` to `role="alert"`.

If a state needs more than these primitives, build it in `components/<domain>/` from them.

## Layout

`layouts/AppLayout.tsx` owns the primary navigation (Events / Timeline / Live / Settings), the
skip link, the active state (`aria-current="page"`) and the footer. Pages render inside it:

```tsx
<AppLayout>
    <section>…</section>
</AppLayout>
```

## Tests

Vitest + jsdom + `@solidjs/testing-library`. Vitest runs in Vite mode `test`, where
`vite.config.ts` keeps only the Solid plugin with `ssr` off so the client runtime is used.
`resources/js/test/setup.ts` unmounts rendered components after each test (Vitest globals are
off, so auto-cleanup does not fire on its own).

```sh
npx vitest run      # or npm test
```

Test components by behaviour: role, accessible name, text, attributes. Avoid asserting on
generated class lists except for the `class` merging contract.

## Design reference

`/_design` renders every primitive. It is served only while `APP_ENV` is not `production`:
the handler checks `laravel::config().app.env.is_production()` on every request and answers 404
otherwise, so the page never renders in production and the gate is server-side.
