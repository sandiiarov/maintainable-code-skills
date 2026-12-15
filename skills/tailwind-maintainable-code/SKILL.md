---
name: tailwind-maintainable-code
description: "Write and review maintainable Tailwind v4: 12 rules on v4 CSS-first setup, theme scale vs arbitrary values, never building class names dynamically, @apply restraint, conditional classes via cn()/cva, unknown/conflicting/deprecated classes, dark mode tokens, no !important utilities, no inline style one-offs, state variants and container queries, class ordering and count, logical and shorthand utilities, plus a zero-install class-validation loop. Use when writing or reviewing Tailwind utility classes in TSX/JSX, Tailwind v4 @theme/@apply CSS, or class helpers. Plain CSS belongs to css-maintainable-code."
---

# Tailwind that stays maintainable

Tailwind keeps styles next to markup, but class strings rot quickly: arbitrary values replace the scale,
class names get built from fragments Tailwind cannot see, `!important` utilities paper over the cascade,
and nothing catches typos. These rules keep utility usage inside the theme and check it mechanically.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts                    # whole repo class validation
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --changed          # what you just edited
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --staged           # index vs HEAD
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --commit [ref]
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --base origin/main
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --pr 42
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --files src/Button.tsx
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --json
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
are this skill's rule tags: `t1`..`t12`.

**The loop is a filter, not the review.** `tailwind` mechanically covers t1, t2, t5, t6, t7, t10 and t11.
t3 (`@apply` restraint), t4 (conditional classes and variants), t8 (inline `style=`), t9 (state variants
and layout) and t12 (v4 CSS-first setup) are judgement — read the changed classes and CSS yourself
against all 12 rules.

## Guidelines

### T1. Theme scale first, arbitrary value last

`w-[13px]` is an escape hatch; if a one-off is genuinely needed, add a token to `@theme`. Name
tokens by role (`--color-surface`, `--color-action`, `--radius-card`), keep the scale small, and do not
quietly grow the default palette screen by screen.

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
class strings. Automatic detection skips `node_modules` and `.gitignore`d paths; register shared or
monorepo package sources explicitly with `@source "../node_modules/..."` (v4), not a v3 safelist.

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
is a component or a variant, a new primitive is `@utility`. When the same class list repeats across
templates, extract the component — a long class list in one named component is not a problem by itself;
repeating it in six places is.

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

`cn()` handles conditional composition and Tailwind-aware conflict merging (`tailwind-merge`); it does
not replace a component API. Expose fixed variants instead of letting callers override internals with a
`className` prop, and do not assume a merge helper understands every custom scale or arbitrary value.
If callers need to override many internal classes for a common state, add an explicit variant.

### T5. No unknown, conflicting or deprecated classes

`itms-center` is a silent no-op; `text-red-500 text-blue-500` conflict; v4 renamed utilities
(`flex-grow` → `grow`, `shadow-sm` → `shadow-xs`, `blur-sm` → `blur-xs`, `rounded-sm` → `rounded-xs`,
`bg-gradient-to-*` → `bg-linear-to-*`), and opacity utilities moved to slash syntax (`bg-blue-500/50`,
not `bg-opacity-*`). The loop reports these with suggestions where the analyzer can see them.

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

`!text-red-500` hides a specificity problem; fix the cascade or component API instead. Never set a
global `important: true` / `@import "tailwindcss" important` to win the same fight.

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

A component's internal layout should respond to its own width, not the viewport. Use built-in variants for
states instead of custom CSS or state classes: `hover:`, `focus-visible:`, `disabled:`, `aria-*:`,
`data-*:`, `group-*:`, `peer-*:`, `odd:`/`even:`. Keep focus visible, pair colour with text or an icon,
and cover empty, error and long-content states.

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

Sort classes with the formatter/prettier plugin; don't hand-sort; declare class helpers (`cn`, `cva`,
`clsx`) in the settings. A long class list in one well-named component is fine; repeating that list
across templates or splitting a component into one-prop wrappers is the smell.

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

### T12. Use Tailwind v4 CSS-first setup and v4 syntax

Tailwind v4 is CSS-first: import with `@import "tailwindcss"` (not `@tailwind base/components/utilities`),
define design tokens in `@theme` instead of `tailwind.config.js` (keep a JS config only for genuinely
dynamic or plugin configuration), and define custom utilities with `@utility`, not `@layer utilities`.
Let the v4 integration handle imports and autoprefixing; do not keep a v3 `postcss-import` +
autoprefixer chain or ship the Play CDN in production. Do not disable Preflight reflexively to fix one
reset difference — override the specific element; disabling it globally is a deliberate compatibility
decision.

Bad:

```css
@tailwind base;
@tailwind components;
@tailwind utilities;
@layer utilities { .content-auto { content-visibility: auto; } }
```

Good:

```css
@import "tailwindcss";
@theme { --color-brand: #3b82f6; }
@utility content-auto { content-visibility: auto; }
```

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "`w-[13px]` is just one value" | Arbitrary values bypass the theme; use the scale or add a token to `@theme`. |
| "Building the class name dynamically is shorter" | Tailwind scans source as plain text; fragments emit no CSS. Map complete class strings. |
| "`@apply` keeps styles reusable" | A component, variant or `@utility` is reusable; `@apply` couples CSS to utility internals. |
| "`!text-red-500` is the quick fix" | It hides a cascade problem; fix the source or use a token. |
| "The inline style is dynamic" | Static one-offs belong in utilities; inline styles are only for runtime values. |
| "The analyzer didn't flag it, so the class works" | The analyzer needs installed Tailwind v4 and its plugin; if it skipped, the result is `attention`, not proof. |
| "Keep `tailwind.config.js` and the old directives; v4 still reads them" | v4 theme customization lives in `@theme`; mixing v3 setup yields ignored config and missing utilities. |
| "Disable Preflight to stop the reset surprises" | Override the specific element; disabling the base layer is a compatibility decision, not a default. |
| "A `className` prop is enough customization" | Arbitrary overrides hide the component API and fight merge tools; expose explicit variants. |

## Red flags

- `@tailwind` directives, `@layer utilities` for new utilities, or `tailwind.config.js` still owning theme tokens in a v4 project.
- v3 leftovers such as `bg-opacity-*`, `bg-gradient-to-*`, or `shadow-sm` where `shadow-xs` was meant.
- A global `important: true` flag or `@import "tailwindcss" important` used to win a specificity fight.
- The same class list copied across templates instead of a component or variant; `className` escape hatches overriding internals.
- Arbitrary value brackets repeated across components; hardcoded colours or hex values in classes.
- Template-literal or string-concatenated class names; class maps built from fragments.
- Long class strings (more than ~15 classes) or hand-sorted class order.
- `@apply` blocks in component CSS; inline `style=` for static values.
- `!` important utilities, unknown/conflicting/deprecated classes.
- Viewport breakpoints inside a component reused in narrow containers.
- `dark:bg-[#...]` second palette instead of tokens or `dark:` variants.

## Verification

Run the loop first, then read the diff against the rules it cannot check.

- [ ] Ran `npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts` for the change scope; every `FIX` item is resolved or justified. A skipped check (`attention`) is reported as incomplete, not clean.
- [ ] Checked all 12 rules, including the judgement items with no mechanical check (t3, t4, t8, t9, t12).
- [ ] Classes are complete static strings from the theme scale; arbitrary values are justified tokens added to `@theme`.
- [ ] `@apply` limited to documented exceptions; conditional classes via `cn()`/`cva`; no static inline `style=`.
- [ ] v4 CSS-first setup is used (`@import "tailwindcss"`, `@theme`, `@utility`, slash opacity, v4 utility names); Preflight is not disabled without a documented reason.
- [ ] Components use state variants and container queries; theme tokens drive dark mode; no `!important` utilities; logical and shorthand utilities used; repeated class lists are extracted into components or variants.
- [ ] Structural findings name the move (extract component/variant, add `@utility`, replace dynamic class map), not just the smell.

## See also

Plain CSS, tokens, specificity and states: `css-maintainable-code` skill. Component markup and
state: `react-maintainable-code` skill.
