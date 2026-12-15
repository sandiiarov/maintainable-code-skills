---
name: tailwind-maintainable-code
description: "Write and review maintainable Tailwind v4: 11 rules on theme scale vs arbitrary values, never building class names dynamically, @apply restraint, conditional classes via cn()/cva, unknown/conflicting/deprecated classes, dark mode tokens, no !important utilities, no inline style one-offs, container queries, class ordering and count, logical and shorthand utilities, plus a zero-install class-validation loop. Use when writing or reviewing Tailwind utility classes in TSX/JSX, Tailwind v4 @theme/@apply CSS, or class helpers. Plain CSS belongs to css-maintainable-code."
---

# Tailwind that stays maintainable

Tailwind keeps styles next to markup, but class strings rot quickly: arbitrary values replace the scale,
class names get built from fragments Tailwind cannot see, `!important` utilities paper over the cascade,
and nothing catches typos. These rules keep utility usage inside the theme and check it mechanically.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
node <this-skill>/scripts/maintain.mjs                    # whole repo class validation
node <this-skill>/scripts/maintain.mjs --changed          # what you just edited
node <this-skill>/scripts/maintain.mjs --staged           # index vs HEAD
node <this-skill>/scripts/maintain.mjs --commit [ref]
node <this-skill>/scripts/maintain.mjs --base origin/main
node <this-skill>/scripts/maintain.mjs --pr 42
node <this-skill>/scripts/maintain.mjs --files src/Button.tsx
node <this-skill>/scripts/maintain.mjs --json
```

The check is `tailwind` class validation through the pinned class analyzer
(`references/tailwind.json`): unknown classes with suggestions, conflicting classes, deprecated v4
utilities, arbitrary values, sort order, class count, hardcoded colours and non-arbitrary violations. It
reads the Tailwind v4 entry stylesheet (`@import "tailwindcss"`) and needs Tailwind v4.1.15+ installed in
the repo plus the analyzer plugin resolvable in the repo `node_modules` or
`~/.cache/maintainable-code/plugins`. Without them the check is skipped with a reason and the report
status is `attention` (coverage partial); an interrupted run never claims clean.

The report prints `FIX` (new in the change), `EXISTING` (already there), `CHECKS` and `RESULT`:
`clean`, `attention` (only existing findings, skipped check or partial coverage) or `fix` (exit 1). Codes
are this skill's rule tags: `t1`..`t11`.

**The loop is a filter, not the review.** `tailwind` mechanically covers t1, t2, t5, t6, t7, t10 and t11.
t3 (`@apply` restraint), t4 (conditional classes and variants), t8 (inline `style=`) and t9 (container
queries) are judgement — read the changed classes and CSS yourself against all 11 rules.

## Guidelines

### T1. Theme scale first, arbitrary value last

`w-[13px]` is an escape hatch; if a one-off is genuinely needed, add a token to `@theme`.

Bad:

```tsx
<div className="w-[13px] p-[15px] text-[11px]" />
```

Good:

```tsx
<div className="w-3.5 p-4 text-xs" />
// or add a token: @theme { --spacing-badge: 13px; } then p-[var(--spacing-badge)]
```

### T2. Never build class names dynamically

Tailwind scans source as plain text; interpolated fragments never generate CSS. Map props to complete
class strings; register extra sources with `@source` (v4), not a v3 safelist.

Bad:

```tsx
<button className={`bg-${color}-600 hover:bg-${color}-500`}>Save</button>
```

Good:

```tsx
const colorVariants = {
  blue: "bg-blue-600 hover:bg-blue-500",
  red: "bg-red-600 hover:bg-red-500",
} as const;
<button className={colorVariants[color]}>Save</button>
```

### T3. Prefer components and utilities to `@apply`

`@apply` is a narrow, documented exception for custom CSS or third-party selectors; a reusable UI piece
is a component or a variant, a new primitive is `@utility`.

Bad:

```css
.btn { @apply rounded-lg bg-blue-600 px-4 py-2 text-white; }
```

Good: a `<Button>` component with variants; use `@utility` only for genuinely new utilities.

### T4. Conditional classes via `cn()`; variants via `cva`

Bad:

```tsx
<button className={"btn " + (active ? "btn-active" : "") + (size === "lg" ? " btn-lg" : "")} />
```

Good:

```tsx
const button = cva("btn", {
  variants: { size: { sm: "btn-sm", lg: "btn-lg" } },
  defaultVariants: { size: "sm" },
});
<button className={cn(button({ size }), active && "btn-active")} />
```

### T5. No unknown, conflicting or deprecated classes

`itms-center` is a silent no-op; `text-red-500 text-blue-500` conflict; v4 renamed utilities
(`flex-grow` → `grow`). The loop reports these with suggestions.

Bad:

```tsx
<div className="flex itms-center flex-grow text-red-500 text-blue-500" />
```

Good:

```tsx
<div className="flex grow items-center text-blue-500" />
```

### T6. Dark mode through tokens/`dark:`, not a second palette

Bad:

```tsx
<div className="bg-white text-black dark:bg-[#111] dark:text-[#eee]" />
```

Good:

```tsx
<div className="bg-surface text-foreground" />   // tokens flip with the theme
```

### T7. No `!important` utilities

`!text-red-500` hides a specificity problem; fix the cascade instead.

Bad:

```tsx
<p className="!text-red-500">Error</p>
```

Good:

```tsx
<p className="text-destructive">Error</p>
```

### T8. No inline `style=` for one-offs

Tailwind covers static values; inline styles are for truly dynamic values (`--x` CSS variables tied to
measurements).

Bad:

```tsx
<div style={{ padding: 15, borderRadius: 6 }} />
```

Good:

```tsx
<div className="rounded-md p-4" />
```

### T9. Container queries for components, mobile-first breakpoints for the page

A component's internal layout should respond to its own width, not the viewport.

Bad:

```tsx
<div className="flex-col md:flex-row" />   // breaks when placed in a narrow sidebar
```

Good:

```tsx
<div className="@container">
  <div className="flex flex-col @md:flex-row" />
</div>
```

### T10. Let the formatter order classes; keep class count sane

Sort classes with the formatter; don't hand-sort; declare class helpers (`cn`, `cva`, `clsx`) in the
settings; split components that need an unwieldy class string.

Bad:

```tsx
<div className="text-white p-4 flex items-center bg-blue-500 font-bold" />   // hand-ordered
```

Good: one canonical order produced by the formatter, variants extracted via `cva`.

### T11. Use logical and shorthand utilities

`ms-`/`me-`, `ps-`/`pe-`, `start-`/`end-` instead of left/right/top/bottom variants, and shorthand
utilities (`size-4`, `p-4`) instead of spelling axes out. Logical utilities adapt to writing direction;
shorthands remove hidden conflicts. Reported by `enforce-logical` and `enforce-shorthand`.

Bad:

```tsx
<div className="ml-4 mr-2 mt-4 mb-4 w-4 h-4" />
```

Good:

```tsx
<div className="ms-4 me-2 my-4 size-4" />
```

## Review checklist

Run the loop first, then read the diff against the rules it cannot check: Tailwind classes complete and
static, not built from fragments; `@apply` limited to documented exceptions; conditional classes via
`cn()`/`cva`; no inline `style=` for static values; components use container queries; theme scale used
before arbitrary values.

## Sources

Tailwind v4 docs (theme, styling with utility classes, detecting classes in source files, adding custom
styles), Tailwind advanced-layouts and css-patterns skills, oxlint-tailwindcss rules.
