---
name: css-tailwind-maintainable-code
description: "Write and review maintainable CSS and Tailwind v4: 22 rules on design tokens, logical properties, specificity, dead styles, motion, focus states, container queries, arbitrary values, dynamic classes, variants and class ordering, plus a zero-install styling loop (styling health, token drift, dead CSS, duplicate blocks, selector complexity). Use when writing or reviewing .css/.scss/.module.css files, Tailwind classes in TSX/JSX, CSS-in-JS, or design tokens."
---

# CSS and Tailwind that stay maintainable

Styles rot quietly: one-off hex values, six-breakpoint ladders, unused classes nobody deletes, `!important`
collected one specificity war at a time. These rules replace breakpoint ladders and one-off values with
tokens, declarations that adapt on their own, and a small measurable loop.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
node <this-skill>/scripts/maintain.mjs                    # whole repo styles
node <this-skill>/scripts/maintain.mjs --changed          # what you just edited
node <this-skill>/scripts/maintain.mjs --staged           # index vs HEAD
node <this-skill>/scripts/maintain.mjs --commit [ref]
node <this-skill>/scripts/maintain.mjs --base origin/main
node <this-skill>/scripts/maintain.mjs --pr 42
node <this-skill>/scripts/maintain.mjs --files src/styles.css
node <this-skill>/scripts/maintain.mjs --tailwind         # opt-in Tailwind class validation
node <this-skill>/scripts/maintain.mjs --json
```

The default check is `styles` from Fallow's scoped CSS analysis (`fallow health --css` with this skill's
`references/metrics.json`): styling health score, token drift (`css-token-drift`), dead surfaces
(`css-dead-surface`), broken references, duplicate blocks, selector complexity. It reads CSS, SCSS, Less,
`<style>` blocks, CSS-in-JS (styled-components, Emotion, StyleX, vanilla-extract, PandaCSS) and Tailwind
`@theme` tokens, works without `node_modules`, and never writes to the repo.

`--tailwind` adds class validation via `oxlint-tailwindcss` through oxlint's `jsPlugins` — unknown classes
with suggestions, conflicting classes, deprecated v4 utilities, arbitrary values, sort order. It needs
Tailwind v4.1.15+ installed in the repo and `oxlint-tailwindcss` resolvable (repo `node_modules` or
`~/.cache/maintainable-code/plugins`); otherwise the check is skipped with a reason.

The report prints `FIX` (new in the change), `EXISTING` (already there), `STYLES` (score and counts by
code), `CHECKS` and `RESULT`: `clean`, `attention` (only existing findings or incomplete coverage) or
`fix` (exit 1). Codes are this skill's rule tags: `c1`..`c12` and `t1`..`t10`.

**The loop is a filter, not the review.** `styles` mechanically covers c1, c4, c5, c6, c7 and t1
(arbitrary values); `--tailwind` covers t1, t2, t4, t5, t6, t7, t9, t10. c2, c3, c8, c9, c10, c11, c12,
t3 and t8 are judgement — read the changed CSS and classes yourself against all 22 rules.

## Guidelines — CSS

### C1. Every value comes from a semantic token

Colour, space, radius, type and shadows come from tokens (`@theme` or custom properties, `oklch()` /
`color-mix()`); hardcoded literals are documented exceptions. Don't promote every coincidentally equal
literal — semantic equality is the test. Validate `oklch`/`color-mix` output for contrast.

Bad:

```css
.card { padding: 13px; border-radius: 6px; color: #3b82f6; }
```

Good:

```css
@theme { --radius-card: 0.5rem; --color-primary: oklch(0.62 0.19 255); }
.card { padding: var(--spacing-4); border-radius: var(--radius-card); color: var(--color-primary); }
```

### C2. Logical properties by default

Use `margin-inline-start`, `padding-block-end`, `inset-block-start` (`ms-`, `me-`, `mbs-` in Tailwind)
instead of left/right/top/bottom, so writing direction is not baked in.

Bad:

```css
.row { margin-left: 1rem; padding-right: 0.5rem; }
```

Good:

```css
.row { margin-inline-start: 1rem; padding-inline-end: 0.5rem; }
```

### C3. One `clamp()` token per fluid size, not a breakpoint ladder

Bad:

```css
h1 { font-size: 1.5rem; }
@media (min-width: 640px) { h1 { font-size: 2rem; } }
@media (min-width: 1024px) { h1 { font-size: 2.5rem; } }
```

Good:

```css
@theme { --text-hero: clamp(1.5rem, 1rem + 2vw, 2.5rem); }
h1 { font-size: var(--text-hero); }
```

Check bounds with zoom, large text, narrow containers and translations.

### C4. Low specificity: no ids, no `!important`, shallow nesting

Fix the specificity cause with layers, `:where()` and single-class selectors before reaching for
`!important`.

Bad:

```css
#app .card .header .title span { color: red !important; }
```

Good:

```css
@layer components { .card-title { color: var(--color-danger); } }
```

### C5. Delete dead styles

Unused classes, `@theme` tokens, `@keyframes`, font faces and CSS-in-JS bindings are maintenance cost.
Reported as candidates — confirm with route/state coverage before deleting.

Bad:

```css
.old_banner { display: none; }   /* nobody references it since 2023 */
```

Good: remove the class, its token and its keyframes together.

### C6. No broken references

A class or animation name must exist in the markup/stylesheet; a typo silently produces no styles.

Bad:

```css
.spinner { animation: spin 1s linear infinite; }   /* @keyframes spin is missing */
```

Good:

```css
@keyframes spin { to { transform: rotate(360deg); } }
.spinner { animation: spin 1s linear infinite; }
```

### C7. No duplicated declaration blocks

The same block in two rules is a token or a shared class waiting to happen.

Bad:

```css
.a { padding: 8px 12px; border-radius: 6px; }
.b { padding: 8px 12px; border-radius: 6px; }
```

Good:

```css
.pill { padding: var(--spacing-2) var(--spacing-3); border-radius: var(--radius-card); }
.a { composes: pill; }
```

### C8. `:hover` only where hover exists; give pressables `:active`

Bad:

```css
.btn:hover { background: var(--color-primary-hover); }
```

Good:

```css
@media (hover: hover) and (pointer: fine) {
  .btn:hover { background: var(--color-primary-hover); }
}
.btn:active { transform: scale(0.98); }
```

### C9. Keep focus visible

Never `outline: none`; style `:focus-visible` with a real outline.

Bad:

```css
button:focus { outline: none; }
```

Good:

```css
button:focus-visible { outline: 2px solid var(--color-ring); outline-offset: 2px; }
```

### C10. Motion only under `prefers-reduced-motion`, naming properties

Never `transition: all`, never `ease-in`; wrap in the media query.

Bad:

```css
.menu { transition: all 0.2s ease-in; }
```

Good:

```css
@media (prefers-reduced-motion: no-preference) {
  .menu { transition: opacity 0.2s ease-out, transform 0.2s ease-out; }
}
```

### C11. `overflow: clip` for clipping

Keep `overflow: hidden` for regions a script scrolls.

Bad:

```css
.hero { overflow: hidden; }
```

Good:

```css
.hero { overflow: clip; }
```

### C12. Layout with grid/flex, tokens for layering, container queries for components

No margin/absolute hacks for flow; z-index from a scale (never 9999); component responsiveness with
@container, page-level with mobile-first breakpoints; `aspect-ratio`/`object-fit` for media.

Bad:

```css
.tooltip { position: absolute; top: 41px; left: 13px; z-index: 9999; }
```

Good:

```css
@theme { --z-tooltip: 30; }
.tooltip { position: absolute; inset-block-start: var(--spacing-10); inset-inline-start: var(--spacing-3); z-index: var(--z-tooltip); }
```

## Guidelines — Tailwind (v4)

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
(`flex-grow` → `grow`). `--tailwind` reports these with suggestions.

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

Sort classes with the formatter / `enforce-sort-order`; don't hand-sort; declare class helpers
(`cn`, `cva`, `clsx`) in the plugin settings; split components that need an unwieldy class string.

Bad:

```tsx
<div className="text-white p-4 flex items-center bg-blue-500 font-bold" />   // hand-ordered
```

Good: one canonical order produced by the formatter, variants extracted via `cva`.

## Review checklist

Run the loop first, then read the diff against the rules it cannot check: is every value a token (or a
documented exception); logical properties; fluid sizing via `clamp()`; specificity low, `!important`
absent; hover/active/focus/reduced-motion states; responsive via container queries; Tailwind classes
complete and static, not built from fragments.

## Sources

MDN (logical properties and values, container queries, `oklch()`, `color-mix()`, `clamp()`), Tailwind v4
docs (theme, styling with utility classes, detecting classes in source files, adding custom styles),
good-css skill (modern CSS techniques), Tailwind advanced-layouts and css-patterns skills, fallow
styling analysis (css-dead-surface, css-broken-reference, css-duplicate-block, css-selector-complexity,
css-token-drift), oxlint-tailwindcss rules.
