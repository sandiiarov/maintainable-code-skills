---
name: react-maintainable-code
description: "Write and review maintainable React (19+) code: 13 focused client-rendering rules on state, effects, hooks, component APIs, keys, refs, forms and actions, and accessibility, plus a zero-install quality loop that reports what a change introduced and references for SSR, Next.js and TanStack Start. Use when writing, editing, or reviewing .tsx/.jsx components, hooks, context, forms, React state or server/client boundaries — including React Compiler-era memoisation questions. Not for React Native or performance-only tuning."
---

# React that stays maintainable

React's slop is rarely a crash. It is state that mirrors other state, an effect that does render work,
five boolean props on one component, an array index used as a key, and a form written as six booleans.
These rules are the taste the React compiler cannot enforce. They cover client-rendered components;
SSR, hydration and framework specifics live in `references/`.

Follow them in new code **and** in edits; where the repo already differs, the repo wins — say so.

## Quality loop

Run it from the repository under review; `<this-skill>` is this skill's directory:

```bash
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts                    # whole repo
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --changed          # what you just edited
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --staged           # index vs HEAD
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --commit [ref]     # one commit vs its parent
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --base origin/main # branch vs main
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --pr 42            # GitHub PR via gh
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --files a.tsx b.tsx
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --json             # full data
```

Opt-in extras: `--effect-rules` adds the effect-anti-pattern rules when
`react-you-might-not-need-an-effect` is resolvable (repo devDependencies or
`~/.cache/maintainable-code/plugins`); `--react-doctor` adds a deep React scan (a11y, architecture,
score) with telemetry and supply-chain checks disabled; `--type-aware` enables the type-aware lint
rules; `--gate-tsc` makes type errors fail the run.

It uses its own `references/lint.json` and `references/metrics.json`, never the repo's configs, writes
nothing to the repo, and needs no `node_modules` for the default checks. The report prints `FIX` (new
in the change), `EXISTING` (already there), `HOTSPOTS`, `CHECKS`, and `RESULT`: `clean`,
`attention` (only existing findings or incomplete coverage) or `fix` (exit 1). Codes are this skill's
rule tags: `r1`..`r13`, plus `r14` for the server/client boundary in `references/ssr.md`.

**The loop is a filter, not the review.** `lint` covers r1, r5, r6, r8, r9, r10, r11 (and r12 with the
jsx-a11y subset); `metrics`/`audit` cover r7 complexity and prop-flow rules; `typecheck` covers prop
types. r2 (effect hygiene), r3 (state shape), r4 (variant APIs), most of r7 (component boundaries), the
rest of r12, and r13 (forms and actions) are judgement — after the loop, read the changed code yourself
against all 13 rules.

## Rendering outside the client

The rules in this file are client-rendering guidelines. When the change also renders on the server or
uses a framework, read the matching reference before reviewing:

- `references/ssr.md` — hydration, the server/client boundary (R14), serialised props, streaming, server-side security.
- `references/nextjs.md` — Next.js App Router: Server Components, `"use client"` placement, caching, Server Actions, metadata and assets.
- `references/tanstack-start.md` — TanStack Start: isomorphic code, server functions, loaders, environment boundaries, selective SSR, code splitting.

## Guidelines

### R1. Derive state during render; never sync it in an effect

If a value comes from props or other state, compute it. Storing it duplicates truth and drifts.
Reset a child's state by changing its `key`, not with an effect that calls setters.

Bad:

```tsx
function Form({ first, last }: { first: string; last: string }) {
  const [full, setFull] = useState("");
  useEffect(() => { setFull(first + " " + last); }, [first, last]);
  return <p>{full}</p>;
}
```

Good:

```tsx
function Form({ first, last }: { first: string; last: string }) {
  const full = first + " " + last;
  return <p>{full}</p>;
}
```

### R2. Effects only synchronise with an external system — and clean up

An effect owns something outside React (subscription, socket, DOM API, analytics) or it is probably
not needed. Return cleanup that mirrors setup.

Bad:

```tsx
useEffect(() => {
  if (product.isInCart) notify(product);      // user action done in an effect
}, [product]);
```

Good:

```tsx
function addToCart() {
  setCart((c) => [...c, product]);
  notify(product);                             // same event, no effect
}

useEffect(() => {
  const id = setInterval(poll, 5000);
  return () => clearInterval(id);             // setup and its cleanup
}, []);
```

Subscribe to external stores and browser values with `useSyncExternalStore`, declaring `subscribe` outside
the component. Use `useEffectEvent` for non-reactive logic read inside an effect, never to silence
`exhaustive-deps`. Fetch through the framework, a loader or a query library; if you must fetch in an
effect, ignore stale responses in the cleanup.

### R3. State is one discriminated union, not boolean flags

Flags permit impossible combinations; a union makes the possible modes enumerable.

Bad:

```tsx
const [loading, setLoading] = useState(false);
const [data, setData] = useState<User | null>(null);
const [error, setError] = useState<Error | null>(null);
```

Good:

```tsx
type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: User }
  | { status: "failed"; error: Error };
```

Place state in the smallest home that works: local `useState` → lifted to the closest common parent
(2–3 siblings) → URL search params for filters/pagination/shareable views → context for read-heavy,
write-rare values (theme, auth, locale) → server cache for remote data → global store only for
client state shared app-wide. Don't drill props through more than three levels. Store IDs or primitives
rather than copies of objects held elsewhere, and prefer flat state. Move transitions spread across many
handlers into a reducer, and add context when deep children dispatch actions. Use built-in state and
context first; server data belongs in a server cache, not a client store.

### R4. Props are a union of variants, not a pile of optional flags

A required discriminant lets callers pass only valid combinations and lets the body switch once.

Bad:

```tsx
function Button(props: { primary?: boolean; danger?: boolean; size?: "sm" | "lg" }) { /* 2^n modes */ }
```

Good:

```tsx
type ButtonProps =
  | { variant: "primary"; size?: "sm" | "lg" }
  | { variant: "danger"; onConfirm: () => void };
```

For layout or body variations prefer composition (`children`, slots, compound subcomponents) over
adding configuration props; keep unions for closed behavioural variants. For multi-part components,
prefer compound components sharing context over `renderX` props or boolean modes; let the provider own
the state implementation and expose a small `state` / `actions` / `meta` contract to children.

### R5. Keys come from identity, never the array index

Index keys make state hop between rows on reorder; a list without keys re-renders wrong.

Bad:

```tsx
{items.map((item, i) => <Row key={i} item={item} />)}
```

Good:

```tsx
{items.map((item) => <Row key={item.id} item={item} />)}
```

### R6. Hooks: top level only, shared logic in a custom hook

No conditionals, loops, nested functions, try/catch. Dependencies are derived from the code, not chosen
— refactor until `exhaustive-deps` is satisfied. React 19's `use()` is the one conditional exception;
pass it a promise created outside render (loader, parent, server, cache) and handle rejection with an
error boundary.

Bad:

```tsx
function Card({ show }: { show: boolean }) {
  if (show) { const [open, setOpen] = useState(false); }
}
```

Good:

```tsx
function useDisclosure(initial = false) {
  const [open, setOpen] = useState(initial);
  return { open, toggle: () => setOpen((v) => !v) };
}

function Card({ show }: { show: boolean }) {
  const { open, toggle } = useDisclosure();
}
```

### R7. One responsibility per component; split at named boundaries

No line-count rule — decompose when a component owns two concerns (data fetching + presentation,
layout + domain logic). The first extracted piece should have a name. Declare components at module top
level; a component defined inside another component gets a new identity every render and loses state.

Bad:

```tsx
function Dashboard() { /* fetch, transform, render chart, edit settings, toast, modal */ }
```

Good:

```tsx
export function Dashboard() {
  const state = useDashboardData();
  return <PageLayout header={<Header />}><DashboardBody state={state} /></PageLayout>;
}
```

### R8. Compiler-aware memoisation: stay pure, don't sprinkle memo

With React Compiler, prefer clear un-memoised code; keep existing manual memoisation and test before
removing it. Mutating props/state or reading refs during render breaks both compiler and humans.

Bad:

```tsx
function List({ items }: { items: Item[] }) {
  items.push(extra);                            // mutates a prop
  return <ul>{items.map((i) => <li key={i.id}>{i.name}</li>)}</ul>;
}
```

Good:

```tsx
function List({ items }: { items: readonly Item[] }) {
  const visible = items.filter((i) => i.visible);
  return <ul>{visible.map((i) => <li key={i.id}>{i.name}</li>)}</ul>;
}
```

### R9. Context carries one change frequency; don't rebuild values every render

Split context by how often it changes, memoise the value object or hoist it; every consumer re-renders
when the provider value changes.

Bad:

```tsx
<ThemeContext value={{ theme, user, setTheme }}>{children}</ThemeContext>
```

Good:

```tsx
<ThemeContext value={theme}>{children}</ThemeContext>
<UserContext value={user}>{children}</UserContext>
```

In React 19 render the context itself as the provider (`<Context value>`), not `<Context.Provider>`.

### R10. Error, loading and empty states are explicit at feature boundaries

A boundary (error + suspense/fallback) per feature; no swallowed failures or blank screens.

Bad:

```tsx
function Page() {
  if (!data) return null;                       // blank on loading and on error
  return <Profile user={data} />;
}
```

Good:

```tsx
function Page() {
  const state = useProfile();
  return (
    <ErrorBoundary fallback={(e) => <ErrorView error={e} />}>
      {state.status === "loading" ? <Skeleton /> : null}
      {state.status === "ready" ? <Profile user={state.data} /> : null}
      {state.status === "failed" ? <ErrorView error={state.error} /> : null}
      {state.status === "empty" ? <EmptyState /> : null}
    </ErrorBoundary>
  );
}
```

Use skeletons (not spinners) for content regions with `aria-busy`/`role="status"`; optimistic updates
must restore the previous state on error. Give each independently loading section its own Suspense and
error boundary, and start independent requests in parallel. Never render a bare number by accident:
`{count && <Badge />}` renders `0`; use a ternary or explicit boolean.

### R11. Refs are imperative escape hatches, not state

Never read/write `ref.current` during render, never pass refs where props belong.

Bad:

```tsx
function Counter() {
  const count = useRef(0);
  count.current += 1;                           // read/write during render
  return <p>{count.current}</p>;
}
```

Good:

```tsx
function Input() {
  const inputRef = useRef<HTMLInputElement>(null);
  const focus = () => inputRef.current?.focus();
  return <><input ref={inputRef} /><button onClick={focus}>Focus</button></>;
}
```

### R12. Keep the HTML semantic and the controls labelled

Buttons are `<button>`, inputs have labels, lists have keys, images have alt text; keyboard paths exist
for every interaction.

Bad:

```tsx
<div onClick={() => save()} className="btn">Save</div>
<img src="/logo.png" />
```

Good:

```tsx
<button type="button" onClick={() => save()}>Save</button>
<img src="/logo.png" alt="Acme" />
```

Follow the WAI-ARIA APG pattern for menus, dialogs, tabs, listboxes and comboboxes; move focus when
content changes and never rely on colour alone to convey state. Give form inputs visible labels, tie
errors with `aria-describedby`, and announce validation with `role="alert"`/`aria-live`. Keep touch
targets at least 24×24px (44×44px comfortable) and give icon-only controls an `sr-only` or `aria-label`
name.

### R13. Use React 19 Actions for forms and optimistic UI

Let the platform own submission, pending and error state instead of hand-rolling booleans. An action is
any async function; when it runs on the server, validation and authorization belong at that boundary
(`references/ssr.md`).

Bad:

```tsx
function Checkout() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    try { await checkout(); } catch (cause) { setError(String(cause)); }
    setPending(false);
  }
  return <form onSubmit={onSubmit}>...</form>;
}
```

Good:

```tsx
const [state, formAction, pending] = useActionState(checkout, initialCheckoutState);
const [optimistic, addOptimistic] = useOptimistic(items);
<form action={formAction}>
  <label htmlFor="note">Note</label>
  <input id="note" name="note" aria-describedby="note-error" />
  {state.error ? <p id="note-error" role="alert">{state.error}</p> : null}
  <button type="submit" disabled={pending}>Pay</button>
</form>;
```

Use `useOptimistic` for immediate feedback and restore or reconcile on failure; the action result owns the
final state. Cover submit, pending, validation, failure and success states.

## Project baseline

React 19 + TypeScript strict; enable React Compiler in new projects and use the latest hooks lint rules
without disabling them. Run the compiler over new components where available. Prefer `<Context value>`
and a `ref` prop; don't rely on `forwardRef` or `defaultProps` for new components unless the library
must support older React. When the app renders on the server or uses a framework, also read the matching
reference in `references/`.

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "It's just derived state, an effect is simpler" | Derived state in an effect is a second source of truth plus a render pass; compute during render. |
| "The compiler memoises it" | The compiler cannot fix impure renders, mutations or broken keys; follow the rules first. |
| "The flag combinations are fine in practice" | Boolean prop piles and flag state admit impossible modes; encode the valid variants. |
| "Index keys are fine, the list is static" | "Static" lists get sorted or filtered; keys from identity prevent state hopping. |
| "As long as it renders, a clickable div is fine" | Keyboard and screen-reader users get no control; use `<button>` and labels. |
| "An effect is fine for resetting child state" | Use a `key` change; an effect reset renders stale state first and runs an extra pass. |
| "`{count && <Badge />}` is fine" | When `count` is `0`, React renders the text `0`; use a ternary or Boolean. |
| "A compound widget needs render props or boolean modes" | Shared context plus children composes without flags; the provider owns state. |
| "A submit handler with `pending` and `error` booleans is clearer" | `useActionState` tracks pending, result and errors together; hand-rolled flags drift and forget double-submit. |
| "Optimistic updates can skip the rollback path" | A failed action must restore or reconcile the optimistic value; the action result owns the final state. |

## Red flags

- `useEffect` that only calls `setState` from props or other state.
- Separate `useState` booleans encoding one lifecycle that should be a union.
- `key={index}` or a list without keys; props mutated during render.
- `memo`/`useMemo`/`useCallback` sprinkled without a measurement; manual memoisation broken by unstable deps.
- A component that fetches, transforms and renders several concerns with no named extracted piece.
- Clickable `<div>`/`<span>`, unlabelled icons or inputs, missing `alt`, no focus path; tiny touch targets; errors not connected with `aria-describedby`/`role="alert"`.
- Components declared inside another component; `renderX` props or boolean modes on multi-part widgets; server data in a client store.
- `{value && <Node />}` rendering a stray `0`; form submissions with hand-rolled pending/error booleans; optimistic state that never rolls back on failure.

## Verification

Run the loop first, then read the diff against rules the loop cannot check.

- [ ] Ran the scope loop (`npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts`); every `FIX` item is resolved or justified, and `EXISTING` is mentioned only in touched code.
- [ ] Checked all 13 rules, including the judgement items with no mechanical check (r2, r3, r4, r7, r12, r13).
- [ ] State is derived during render or lives in the smallest suitable home; props and state are valid variants; keys come from identity.
- [ ] Effects only synchronise with an external system and clean up; refs are not read/written during render.
- [ ] Loading, empty, error and success states are explicit; forms use Actions/optimistic state with labels, `aria-describedby` errors and `role="alert"`; keyboard, focus, labels, alt text, touch targets and screen-reader names are present (WAI-ARIA APG for composite widgets).
- [ ] Actions own submission, pending, error and result state; optimistic updates reconcile on failure; labels, `aria-describedby` errors and `role="alert"` are present.
- [ ] If the change touches SSR, hydration, Next.js or TanStack Start, the matching reference checklist was walked (`references/ssr.md` R14, `references/nextjs.md`, `references/tanstack-start.md`).
- [ ] Structural findings name the move (split component, extract hook, replace flags with a union, move state), not just the smell.

## See also

Typing, errors and module rules outside React: `typescript-maintainable-code` skill. Tokens and
styles: `css-maintainable-code` and `tailwind-maintainable-code` skills. Test files:
`vitest-maintainable-code` skill. Server rendering, hydration and framework specifics:
`references/ssr.md`, `references/nextjs.md`, `references/tanstack-start.md`.
