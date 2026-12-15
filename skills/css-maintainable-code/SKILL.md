---
name: css-maintainable-code
description: "Write and review maintainable CSS: 12 rules on design tokens, logical properties, clamp() fluid sizes, specificity, dead styles, broken references, duplicate blocks, hover and active states, focus, reduced motion, overflow clip, layout and container queries, plus a zero-install styling loop (styling health, token drift, dead CSS, broken references, duplicate blocks, selector complexity). Use when writing or reviewing .css/.scss/.sass/.less/.module.css files, CSS-in-JS, or design tokens. Tailwind utility classes belong to tailwind-maintainable-code."
---

# CSS that stays maintainable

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
node <this-skill>/scripts/maintain.mjs --json
```

The check is `styles` from the scoped CSS analysis (`references/metrics.json`): styling health score,
token drift (`css-token-drift`), dead surfaces (`css-dead-surface`), broken references, duplicate blocks,
selector complexity. It reads CSS, SCSS, Less, `<style>` blocks and CSS-in-JS (styled-components, Emotion,
StyleX, vanilla-extract, PandaCSS), works without `node_modules`, and never writes to the repo. Scope and
whole-repo runs cover CSS files; Tailwind class usage belongs to `tailwind-maintainable-code`.

The report prints `FIX` (new in the change), `EXISTING` (already there), `STYLES` (score and counts by
code), `CHECKS` and `RESULT`: `clean`, `attention` (only existing findings or incomplete coverage) or
`fix` (exit 1). Codes are this skill's rule tags: `c1`..`c12`.

**The loop is a filter, not the review.** `styles` mechanically covers c1 (hardcoded values in CSS), c4,
c5, c6 and c7. c2, c3, c8, c9, c10, c11 and c12 are judgement — read the changed CSS yourself against all
12 rules.

## Guidelines

### C1. Every value comes from a semantic token

Colour, space, radius, type and shadows come from tokens (`@theme` or custom properties, `oklch()` /
`color-mix()`); hardcoded literals are documented exceptions. Don't promote every coincidentally equal
literal — semantic equality is the test. Validate `oklch`/`color-mix()` output for contrast.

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

Use `margin-inline-start`, `padding-block-end`, `inset-block-start` instead of left/right/top/bottom, so
writing direction is not baked in.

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

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "It's one hex value, tokens are overkill" | One-off values are how the sixth shade of blue appears; add the token or document the exception in the same change. |
| "`!important` fixes it" | It moves the specificity war to the next selector; fix layers, `:where()` or the selector. |
| "The class might be used somewhere" | Unreferenced classes, tokens and keyframes are dead weight; confirm with route/state coverage, then delete. |
| "Hover works fine on my desktop" | Touch devices stick hover states; guard with `@media (hover: hover)` and give `:active`. |
| "I'll remove the outline to clean up focus" | That breaks keyboard accessibility; replace it with a visible `:focus-visible` ring. |
| "Three breakpoints for one font size is normal" | Use one `clamp()` token; breakpoint ladders drift and multiply. |

## Red flags

- Hardcoded colours, spacing, radii, shadows or z-index (especially 9999) outside tokens.
- `!important`, id selectors, deep descendant chains, nested overrides.
- `outline: none` or `:focus` without a `:focus-visible` replacement.
- `transition: all`, `ease-in`, or motion outside `prefers-reduced-motion`.
- Orphan classes, unused `@theme` tokens or `@keyframes`; duplicate declaration blocks.
- `overflow: hidden` used only for clipping; pixel-perfect `top/left` positioning for flow.
- Unguarded `:hover` rules; colour as the only state indicator.

## Verification

Run the loop first, then read the diff against the rules it cannot check.

- [ ] Ran `node <this-skill>/scripts/maintain.mjs` for the change scope; every `FIX` item is resolved or justified.
- [ ] Checked all 12 rules, including the judgement items with no mechanical check (c2, c3, c8, c9, c10, c11, c12).
- [ ] Every value is a token or a documented exception; logical properties used; fluid sizing via one `clamp()` token.
- [ ] Specificity is low, no `!important` or ids; duplicate blocks share a token or class.
- [ ] Hover/active/focus/reduced-motion states are covered; contrast validated for new `oklch()`/`color-mix()` values.
- [ ] Dead styles removed only after checking route/state/external consumers.
- [ ] Structural findings name the move (extract token, add layer, replace class, collapse breakpoint ladder), not just the smell.

## See also

Tailwind utilities and `@theme` usage in TSX: `tailwind-maintainable-code` skill. Component markup and
state: `react-maintainable-code` skill.

## Sources

MDN (logical properties and values, container queries, `oklch()`, `color-mix()`, `clamp()`), good-css
skill (modern CSS techniques), fallow styling analysis (css-dead-surface, css-broken-reference,
css-duplicate-block, css-selector-complexity, css-token-drift).
