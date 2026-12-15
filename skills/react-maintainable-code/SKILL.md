---
name: react-maintainable-code
description: "Write and review maintainable React (19+) code: 13 focused rules on state, effects, hooks, component APIs, keys, refs and server/client boundaries, plus a zero-install quality loop that reports what a change introduced. Use when writing, editing, or reviewing .tsx/.jsx components, hooks, context, or React state — including React Compiler-era memoisation questions. Not for React Native or performance-only tuning."
---

# React that stays maintainable

React's slop is rarely a crash. It is state that mirrors other state, an effect that does render work,
five boolean props on one component, an array index used as a key, and a client boundary that drags
half the server tree with it. These rules are the taste the React compiler cannot enforce.

Follow them in new code **and** in edits; where the repo already differs, the repo wins — say so.

## Quality loop

Run it from the repository under review; `<this-skill>` is this skill's directory:

```bash
node <this-skill>/scripts/maintain.mjs                    # whole repo
node <this-skill>/scripts/maintain.mjs --changed          # what you just edited
node <this-skill>/scripts/maintain.mjs --staged           # index vs HEAD
node <this-skill>/scripts/maintain.mjs --commit [ref]     # one commit vs its parent
node <this-skill>/scripts/maintain.mjs --base origin/main # branch vs main
node <this-skill>/scripts/maintain.mjs --pr 42            # GitHub PR via gh
node <this-skill>/scripts/maintain.mjs --files a.tsx b.tsx
node <this-skill>/scripts/maintain.mjs --json             # full data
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
rule tags: `r1`..`r13`.

**The loop is a filter, not the review.** `lint` covers r1, r5, r6, r8, r9, r10, r11 (and r12 with the
jsx-a11y subset); `metrics`/`audit` cover r13 and prop-flow via the React/Next plugin; `typecheck`
covers prop types. r2 (effect hygiene), r3 (state shape), r4 (variant APIs), r7 (component boundaries)
and the rest of r12 are judgement — after the loop, read the changed code yourself against all 13 rules.

## Guidelines

### R1. Derive state during render; never sync it in an effect

If a value comes from props or other state, compute it. Storing it duplicates truth and drifts.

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
client state shared app-wide. Don't drill props through more than three levels.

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
adding configuration props; keep unions for closed behavioural variants.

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
— refactor until `exhaustive-deps` is satisfied. React 19's `use()` is the one conditional exception.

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
layout + domain logic). The first extracted piece should have a name.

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
<ThemeContext.Provider value={{ theme, user, setTheme }}>{children}</ThemeContext.Provider>
```

Good:

```tsx
<ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
<UserContext.Provider value={user}>{children}</UserContext.Provider>
```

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
must restore the previous state on error.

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
content changes and never rely on colour alone to convey state.

### R13. Respect the server/client boundary

`"use client"` / `"use server"` are the first statement; no server-only exports from client files; no
barrels that mix client and server modules; only serialisable, minimal props cross to the client.

Bad:

```tsx
"use client";
export const metadata = { title: "Orders" };     // server-only export in a client file
// passes the whole 400-row dataset to a client component
```

Good:

```tsx
// server component imports the client leaf only where interaction starts
import { OrderFilter } from "./OrderFilter";
export const metadata = { title: "Orders" };
export default function Orders({ rows }: { rows: Order[] }) {
  return <OrderFilter options={rows.map((r) => r.status)} />;
}
```

## Project baseline

React 19 + TypeScript strict; run the compiler over new components where available and keep
`"use client"` at the smallest interactive leaf. Don't rely on `forwardRef` for new components (ref is a
prop now) unless the library must support older React.

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "It's just derived state, an effect is simpler" | Derived state in an effect is a second source of truth plus a render pass; compute during render. |
| "The compiler memoises it" | The compiler cannot fix impure renders, mutations or broken keys; follow the rules first. |
| "The flag combinations are fine in practice" | Boolean prop piles and flag state admit impossible modes; encode the valid variants. |
| "Index keys are fine, the list is static" | "Static" lists get sorted or filtered; keys from identity prevent state hopping. |
| "As long as it renders, a clickable div is fine" | Keyboard and screen-reader users get no control; use `<button>` and labels. |
| "I'll put 'use client' at the page level" | That drags the tree into the client bundle; put it at the smallest interactive leaf. |

## Red flags

- `useEffect` that only calls `setState` from props or other state.
- Separate `useState` booleans encoding one lifecycle that should be a union.
- `key={index}` or a list without keys; props mutated during render.
- `memo`/`useMemo`/`useCallback` sprinkled without a measurement; manual memoisation broken by unstable deps.
- A component that fetches, transforms and renders several concerns with no named extracted piece.
- Clickable `<div>`/`<span>`, unlabelled icons or inputs, missing `alt`, no focus path.
- `"use client"` at a route/page root, server-only exports in a client file, or a whole dataset passed to a client leaf.

## Verification

Run the loop first, then read the diff against rules the loop cannot check.

- [ ] Ran the scope loop; every `FIX` item is resolved or justified, and `EXISTING` is mentioned only in touched code.
- [ ] Checked all 13 rules, including the judgement items with no mechanical check (r2, r3, r4, r7, r12).
- [ ] State is derived during render or lives in the smallest suitable home; props and state are valid variants; keys come from identity.
- [ ] Effects only synchronise with an external system and clean up; refs are not read/written during render.
- [ ] Loading, empty, error and success states are explicit; keyboard, focus, labels and alt text are present (WAI-ARIA APG for composite widgets).
- [ ] Client boundaries sit at the smallest interactive leaf; only minimal serialisable props cross them.
- [ ] Structural findings name the move (split component, extract hook, replace flags with a union, move boundary), not just the smell.

## See also

Typing, errors and module rules outside React: `typescript-maintainable-code` skill. Tokens and
styles: `css-maintainable-code` and `tailwind-maintainable-code` skills. Test files:
`vitest-maintainable-code` skill.

## Sources

react.dev (Choosing the State Structure, You Might Not Need an Effect, Rules of Hooks, React Compiler,
React 19 notes), react-hooks v7 rule set, fallow React/Next analysis, oxlint react rules, Vercel
composition-patterns and react-best-practices (structure and selected rules).
