# Maintainable Code Skills

Agent skills for writing and reviewing code that stays maintainable. Each skill is self-contained: a guideline document (`SKILL.md`) plus a zero-install review loop that reports what a change introduced.

Built for any agent supporting the [Agent Skills](https://agentskills.io) format (in particular [Pi](https://github.com/earendil-works/pi-coding-agent), Claude Code, Codex, Cursor) and installed into `~/.agents/skills/`.

## Skills

| Skill | Scope | Rules | Review loop |
|---|---|---|---|
| [`typescript-maintainable-code`](skills/typescript-maintainable-code/SKILL.md) | TypeScript (`.ts`, `.tsx`), framework-agnostic | 31 guidelines | `lint`, `metrics`, `audit`, `typecheck` |
| [`react-maintainable-code`](skills/react-maintainable-code/SKILL.md) | React 19+ (`.tsx`, `.jsx`), hooks, context, state, forms and actions; SSR, Next.js and TanStack Start in references | 13 rules (+ R14 SSR) | `lint`, `metrics`, `audit`, `typecheck`, optional `--effect-rules` / `--react-doctor` |
| [`css-maintainable-code`](skills/css-maintainable-code/SKILL.md) | CSS, CSS modules, CSS-in-JS, design tokens, selector discipline, naming and ownership, touch targets | 15 rules | `styles` (health, token drift, dead CSS, broken references, duplicate blocks, selector complexity) |
| [`tailwind-maintainable-code`](skills/tailwind-maintainable-code/SKILL.md) | Tailwind CSS-first setup, utility classes in TSX/JSX, `@theme`/`@apply` CSS, class helpers, state variants | 12 rules | `tailwind` (class validation; needs Tailwind 4.1.15+ and its analyzer installed) |
| [`vitest-maintainable-code`](skills/vitest-maintainable-code/SKILL.md) | Vitest test files (`*.test.*`, `*.spec.*`, `__tests__/`), mocks, fixtures, snapshots, test contract | 11 rules | `lint`, `typecheck` |

Every skill covers both **writing** new code and **reviewing** a change: commits, branches, PRs, staged files or specific files.

## Install

Copy the skills you want into your agent's skill directory:

```bash
git clone https://github.com/sandiiarov/maintainable-code-skills.git
mkdir -p ~/.agents/skills
cp -R maintainable-code-skills/skills/* ~/.agents/skills/
```

Or with the `skills` CLI:

```bash
npx skills add sandiiarov/maintainable-code-skills -s '*' -g -a pi
```

Each skill directory contains `SKILL.md`, `references/` (pinned analyzer configs plus, where relevant, SSR/framework references) and `scripts/maintain.ts` (the review loop).

## The review loop

Every skill ships a TypeScript `scripts/maintain.ts`. It is zero-install: it needs Node and `npx`; the script runs through the pinned `oxc-node` TypeScript runner (`npx -y @oxc-node/cli@1.0.4 <script>`), fetches its pinned analyzers into the npm cache on first run, never reads the target repository's configs, and never writes into the repository.

```bash
# from the repository you want to review
npx -y @oxc-node/cli@1.0.4 ~/.agents/skills/typescript-maintainable-code/scripts/maintain.ts --changed
npx -y @oxc-node/cli@1.0.4 ~/.agents/skills/react-maintainable-code/scripts/maintain.ts --base main
npx -y @oxc-node/cli@1.0.4 ~/.agents/skills/css-maintainable-code/scripts/maintain.ts --staged
npx -y @oxc-node/cli@1.0.4 ~/.agents/skills/tailwind-maintainable-code/scripts/maintain.ts --files src/Button.tsx
npx -y @oxc-node/cli@1.0.4 ~/.agents/skills/vitest-maintainable-code/scripts/maintain.ts --commit
```

Shared scope and output flags:

| Flag | Scope |
|---|---|
| `--changed` | working tree changes plus untracked files |
| `--staged` | staged changes |
| `--commit [ref]` | a commit (default `HEAD`) |
| `--base <ref>` | branch changes since merge-base with `ref` |
| `--pr <n>` | GitHub PR diff (via `gh`) |
| `--files <paths...>` | specific files |
| `--json` | machine-readable report |
| `--root <dir>` | target repository (default: cwd) |

Without a scope flag the loop reviews the whole repository.

Skill-specific options live in each `SKILL.md`.

### Reading the report

The report is built for agents and for diffs, not dashboards:

- `FIX` — findings attributable to the change (added line, new/untracked file, or introduced by the audit). Fix these.
- `EXISTING` — findings in touched files that the change did not create. Mention only when they sit in code you changed.
- `HOTSPOTS` — the most complex functions (where applicable).
- `CHECKS` — one row per check with `ok`, `partial`, `skipped` or `issues`.
- `RESULT` — `clean` (complete run, nothing found), `attention` (only pre-existing findings or incomplete coverage, exit 0) or `fix` (new findings or tool failure, exit 1).

Findings carry the guideline numbers from `SKILL.md` (for example `r1`, `c5`, `v4`, `g12`). No tool severity is shown: all analyzer rules are set to warn, so the verdict comes from attribution.

**The loop is a filter, not the review.** Mechanical checks cover roughly half the rules; after the loop, read the changed code against the full guideline list in `SKILL.md`.

## Development

Contributor checks cover all five runners:

```bash
npm ci
npm run typecheck   # strict tsc over skills/*/scripts/maintain.ts and tests
npm test            # node:test suite for parsers, scope and diff helpers
```

GitHub Actions runs the same checks on push and pull requests.

## Rules only, no vendor lock-in

The guideline documents and reports stay tool-agnostic: they speak of `lint`, `metrics`, `audit`, `styles`, `typecheck` and `deep`. Pinned runner and analyzer versions and configs live in `scripts/maintain.ts` and `references/`; update or replace them without touching the rules.

## Layout

```text
skills/
  typescript-maintainable-code/
    SKILL.md
    references/{lint.json,metrics.json}
    scripts/maintain.ts
  react-maintainable-code/
    SKILL.md
    references/{lint.json,metrics.json,ssr.md,nextjs.md,tanstack-start.md}
    scripts/maintain.ts
  css-maintainable-code/
    SKILL.md
    references/metrics.json
    scripts/maintain.ts
  tailwind-maintainable-code/
    SKILL.md
    references/tailwind.json
    scripts/maintain.ts
  vitest-maintainable-code/
    SKILL.md
    references/lint.json
    scripts/maintain.ts
tests/
  maintain.test.ts
```

---

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
