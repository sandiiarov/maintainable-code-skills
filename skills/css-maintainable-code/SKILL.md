---
name: css-maintainable-code
description: "Write and review maintainable CSS: 15 rules on design tokens, relative units, logical properties, clamp() fluid sizes, specificity and lean selectors, dead styles, broken references, duplicate blocks, hover and active states, focus, reduced motion, overflow clip, layout and container queries, never undoing styles, class naming and ownership, and touch targets, plus a zero-install styling loop (styling health, token drift, dead CSS, broken references, duplicate blocks, selector complexity). Use when writing or reviewing .css/.scss/.sass/.less/.module.css files, CSS-in-JS, or design tokens. Tailwind utility classes belong to tailwind-maintainable-code."
---

# CSS that stays maintainable

Styles rot quietly: one-off hex values, six-breakpoint ladders, unused classes nobody deletes, `!important`
collected one specificity war at a time. These rules replace breakpoint ladders and one-off values with
tokens, declarations that adapt on their own, and a small measurable loop.

Where the project already has a style guide, naming convention or CSS methodology, it wins — consistency
beats personal preference. Comment the reason behind non-obvious decisions and workarounds.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts                    # whole repo styles
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --changed          # what you just edited
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --staged           # index vs HEAD
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --commit [ref]
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --base origin/main
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --pr 42
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --files src/styles.css
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --json
```

The check is `styles` from the scoped CSS analysis (`references/metrics.json`): styling health score,
token drift (`css-token-drift`), dead surfaces (`css-dead-surface`), broken references, duplicate blocks,
selector complexity. It reads CSS, SCSS, Less, `<style>` blocks and CSS-in-JS (styled-components, Emotion,
StyleX, vanilla-extract, PandaCSS), works without `node_modules`, and never writes to the repo. Scope and
whole-repo runs cover CSS files; Tailwind class usage belongs to `tailwind-maintainable-code`.

The report prints `FIX` (new in the change), `EXISTING` (already there), `STYLES` (score and counts by
code), `CHECKS` and `RESULT`: `clean`, `attention` (only existing findings or incomplete coverage) or
`fix` (exit 1). Codes are this skill's rule tags: `c1`..`c15`.

**The loop is a filter, not the review.** `styles` mechanically covers c1 (hardcoded values in CSS), c4,
c5, c6 and c7. c2, c3, c8, c9, c10, c11, c12, c13, c14 and c15 are judgement — read the changed CSS
yourself against all 15 rules.

## Guidelines

### C1. Every value comes from a semantic token

Colour, space, radius, type and shadows come from tokens (`@theme` or custom properties, `oklch()` /
`color-mix()`); hardcoded literals are documented exceptions. Don't promote every coincidentally equal
literal — semantic equality is the test. Validate `oklch`/`color-mix()` output for contrast, declare
`color-scheme`, and re-check contrast whenever tokens or themes change. Prefer
relative units (`rem`, `em`, unitless `line-height`, `%`, `fr`) over fixed `px` for type and spacing,
and never keep a magic number just because it happens to work.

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

### C4. Low specificity and lean selectors: no ids, no `!important`, no qualified selectors

Fix the specificity cause with layers, `:where()` and single-class selectors before reaching for
`!important`. Avoid ids, qualified selectors (`ul.nav`, `a.button`), extra ancestors
(`body #container .list li`), universal or broad tag selectors (`.container *`, `.followers span`) and
nesting deeper than three levels: they couple styles to the DOM, multiply overrides and break when the
markup moves.

Bad:

```css
#app .card .header .title span { color: red !important; }
ul.nav .container * { margin: 0; }
```

Good:

```css
@layer components { .card-title { color: var(--color-danger); } }
.nav .nav-item { margin-block: 0; }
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
@container, page-level with mobile-first breakpoints; `aspect-ratio`/`object-fit` for media. Size
reusable components by content and padding (`min-width`/`max-width`, `fit-content`) instead of fixed
width/height; let the layout parent own placement and spacing, using `gap` on the flex/grid parent rather
than child margins; fix layout with grid/flex/gap, never negative-margin brute force. Use `dvh`/`svh`
rather than `100vh` for full-height mobile layouts.

Bad:

```css
.tooltip { position: absolute; top: 41px; left: 13px; z-index: 9999; }
```

Good:

```css
@theme { --z-tooltip: 30; }
.tooltip { position: absolute; inset-block-start: var(--spacing-10); inset-inline-start: var(--spacing-3); z-index: var(--z-tooltip); }
```

### C13. Never undo styles; extend with a variant instead

Rules should add to earlier layers, not take away. A rule that resets padding, border or background added
elsewhere signals a base selector that is too broad; move those declarations to the shared class or add
a modifier class owned by the component instead. Compose with multiple classes rather than overriding.
The same applies to shorthands (`background`, `font`, `border`) that silently reset sub-properties: use
longhand when composing.

Bad:

```css
h2 { font-size: 2em; padding-bottom: 0.5em; border-bottom: 1px solid #ccc; }
.no-border { padding-bottom: 0; border-bottom: none; }
```

Good:

```css
.heading { font-size: 2em; }
.heading--ruled { padding-bottom: 0.5em; border-bottom: 1px solid var(--color-border); }
```

### C14. Name and scope styles by ownership

Names describe purpose, not appearance or a vague noun: `.profile-loading-indicator` beats `.loading`,
`.menu-wide` beats `.menu.wide`. Follow one convention for the project (BEM, ITCSS, OOCSS, CSS Modules);
namespace by owner (`.sidebar-foo`, `.sidebar-bar`); spell full class names in source so they can be
searched — Sass `&-suffix` interpolation hides the generated class name. Put a component's styles with
the component and let its owner define modifiers; a page context must not style another component's
internals or redefine the same key selector in several contexts. Organize sheets from general to
specific — reset/base, tokens, utilities, layout, components/pages — split large files by ownership, and
comment section boundaries or non-obvious workarounds.

Bad:

```css
/* page.css */
.loading { opacity: 0.5; }                 /* vague, global collision */
.sidebar .btn { background: #ff0000; }     /* styles another component from a page */
```

Good:

```css
/* profile.css — owned by Profile */
.profile-loading-indicator { opacity: 0.5; }
/* button.css — sole owner of .button variants */
.button--danger { background: var(--color-danger); }
```

### C15. Make interactive targets large enough for touch and keyboard

Size targets for coarse pointers: at least 24×24px (WCAG 2.5.8) and 44×44px comfortable, with spacing
between adjacent targets; scale up under `@media (pointer: coarse)`. Never hide the only affordance behind
hover or use a tiny icon hit area; pair colour with text or an icon and keep focus visible.

Bad:

```css
.icon-button { width: 16px; height: 16px; }
```

Good:

```css
.icon-button { min-width: 44px; min-height: 44px; }
@media (pointer: coarse) { .icon-button { min-width: 48px; min-height: 48px; } }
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
| "Overriding the base rule with a reset class is faster" | Undoing styles deepens the cascade; move base declarations to a shared class and add a modifier. |
| "The page needs a tweak here" | Style the component that owns the element, not the page context; context overrides create hidden coupling. |
| "`&-bar` keeps the namespace DRY" | Generated class names vanish from search; spell full class names or follow the project convention. |
| "The icon button looks fine at 16px" | Coarse pointers need 24–44px targets with spacing; tiny hit areas are unusable on touch. |

## Red flags

- Hardcoded colours, spacing, radii, shadows or z-index (especially 9999) outside tokens.
- `!important`, id selectors, qualified/universal/extra selectors, nesting deeper than three levels.
- Rules that reset earlier declarations (`padding: 0`, `border: none`, `background: transparent` overrides) or the same key selector redefined in several contexts.
- Vague or global class names (`.loading`, `.card`), classes generated by `&`/interpolation, or styles living in the wrong owner's file.
- Inline `style=` attributes on markup.
- `outline: none` or `:focus` without a `:focus-visible` replacement.
- `transition: all`, `ease-in`, or motion outside `prefers-reduced-motion`.
- Orphan classes, unused `@theme` tokens or `@keyframes`; duplicate declaration blocks.
- `overflow: hidden` used only for clipping; pixel-perfect `top/left` positioning for flow.
- Unguarded `:hover` rules; colour as the only state indicator.
- Interactive targets under 24×24px or crowded together; hover-only affordances; `100vh` instead of `dvh`; sibling spacing via child margins instead of parent `gap`.

## Verification

Run the loop first, then read the diff against the rules it cannot check.

- [ ] Ran `npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts` for the change scope; every `FIX` item is resolved or justified.
- [ ] Checked all 15 rules, including the judgement items with no mechanical check (c2, c3, c8, c9, c10, c11, c12, c13, c14, c15).
- [ ] Every value is a token or a documented exception; relative units/unitless line-height used; logical properties used; fluid sizing via one `clamp()` token.
- [ ] Specificity is low: no `!important`, ids, qualified/universal/extra selectors, or nesting past three levels; duplicate blocks share a token or class.
- [ ] No rules undo earlier styles; variants extend shared classes; no shorthand silently resets sub-properties.
- [ ] Class names are descriptive, namespaced and searchable; styles live with their owning component; sheets are ordered base → tokens → utilities → layout → components and non-obvious decisions have comments.
- [ ] Hover/active/focus/reduced-motion states are covered; contrast validated for new `oklch()`/`color-mix()` values and after theme changes; `color-scheme` declared.
- [ ] Interactive targets meet minimum size/spacing on coarse pointers; sibling spacing uses parent `gap`; full-height layouts use `dvh`/`svh`.
- [ ] Dead styles removed only after checking route/state/external consumers.
- [ ] Structural findings name the move (extract token, add layer, replace class, move styles to the owner), not just the smell.

## See also

Tailwind utilities and `@theme` usage in TSX: `tailwind-maintainable-code` skill. Component markup and
state: `react-maintainable-code` skill.
