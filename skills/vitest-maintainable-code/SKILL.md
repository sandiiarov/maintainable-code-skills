---
name: vitest-maintainable-code
description: "Write and review maintainable Vitest tests: 11 rules on behaviour over internals, edge cases, naming, conditionals, focused/disabled tests, mocking at seams, snapshots, fixtures and repository test contracts, plus a zero-install test-file loop (vitest rules via a pinned lint config and typecheck). Use when writing, editing, or reviewing *.test.* / *.spec.* files, mocks, fixtures or snapshots."
---

# Vitest tests that stay maintainable

Tests pass and still rot: they assert internals, mock everything, skip edge cases, leak state between
runs, and pile on snapshots nobody reads. The default check runs only over test files and never needs
the repo's `node_modules`.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts                    # whole repo test files
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --changed          # test files you edited
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --staged
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --commit [ref]
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --base origin/main
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --pr 42
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --files src/user.test.ts
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --json
```

It uses its own `references/lint.json` (TypeScript baseline + curated `vitest` plugin rules, applied
only to test files), never the repo's config, writes nothing, and needs no `node_modules` (typecheck
degrades to `partial` without them). Scopes are filtered to test files (`*.test.*`, `*.spec.*`,
`__tests__/`); a scope with no test files prints `no test files in scope`.

The report prints `FIX` (new in the change), `EXISTING` (already there), `CHECKS` and `RESULT`:
`clean`, `attention` (only existing findings or incomplete coverage) or `fix` (exit 1). Codes are this
skill's rule tags: `v1`..`v11`.

**The loop is a filter, not the review.** `lint` covers v4, v5, v6, v8, v9, v10; `typecheck` catches
typed mocks. v1 (behaviour vs internals), v2 (edge cases), v3 (names), v7 (mock boundaries) and v11
(repository test contract) are judgement — read the changed tests yourself against all 11 rules. Confirm
the suite runs with the repository's established test command: narrowest test first, broaden when shared
setup changes, and fall back to `vitest run` (never watch mode).

## Guidelines

### V1. Test behaviour, not internals

If the internals changed but behaviour stayed correct, the test should still pass. Mock at the seam, not
the unit you are testing. In component tests, query by role or label first, visible text next, test ID
last; use `userEvent.setup()` over `fireEvent`, await `findBy`, and use `queryBy` only to assert absence.

Bad:

```ts
it("calls the private cache", () => {
  const svc = new Service();
  svc.load("x");
  expect(svc._cache.has("x")).toBe(true);
});
```

Good:

```ts
it("returns the cached price for a repeated lookup", async () => {
  const dir = makeDirectory({ "sku_1": 500 });
  await dir.priceOf("sku_1");
  expect(await dir.priceOf("sku_1")).toBe(500);
  expect(dir.lookups).toBe(1);
});
```

### V2. Cover edge cases explicitly

Empty input, null/undefined, boundaries, a failed network call, the error path — not just the happy path.

Bad:

```ts
it("parses a quantity", () => {
  expect(parseQuantity("3")).toEqual({ ok: true, value: 3 });
});
```

Good:

```ts
it.each([
  ["", "must be a positive integer"],
  ["0", "must be a positive integer"],
  ["-1", "must be a positive integer"],
  ["abc", "must be a positive integer"],
])("parseQuantity(%j) fails", (raw, error) => {
  expect(parseQuantity(raw)).toEqual({ ok: false, error });
});
```

### V3. One behaviour per test, short behaviour names

"formats USD prices" beats "should correctly return the formatted price string when given a valid
positive number". The name states the behaviour, not the method.

Bad:

```ts
it("should correctly format currency when value is valid", () => { /* … */ });
```

Good:

```ts
it("formats USD prices", () => { /* … */ });
```

Structure each test as Arrange–Act–Assert. Prefer DAMP (descriptive and meaningful phrases) over DRY in
tests: duplication is fine when it keeps a test readable on its own. One assertion concept per test.

### V4. Avoid branching that changes which assertions run

Use `test.each` / `test.for` for tables instead of `if` around `expect`. Conditional setup is fine.

Bad:

```ts
it("validates", () => {
  if (input) expect(validate(input)).toBe(true);
  else expect(validate("")).toBe(false);
});
```

Good:

```ts
it.each([[{ id: 1 }, true], ["", false]])("validate(%j) is %j", (input, ok) => {
  expect(Boolean(validate(input as never))).toBe(ok);
});
```

### V5. Every test asserts something

A suite that runs without an expectation proves nothing.

Bad:

```ts
it("saves the user", async () => { await save(user); });
```

Good:

```ts
it("saves the user", async () => {
  await save(user);
  expect(await repo.get(user.id)).toMatchObject({ id: user.id });
});
```

### V6. No `.only`, `.skip` or commented-out tests committed

Focused tests hide the rest of the suite; disabled and commented tests are dead code in the test run.

Bad:

```ts
it.only("formats prices", () => { /* … */ });
// it("legacy", () => { /* … */ });
```

Good: remove `.only` and fix or delete the dead test.

### V7. Mock at the seam, not everything

Mocks are for slow or non-deterministic dependencies. Prefer `vi.mock(import('./dep.js'))` for typed
mocks; in Vitest 5 `vi.mock` is hoisted and must be file-scoped (nested calls throw), the specifier must
match the production import, and handles used by its factory belong in `vi.hoisted`. `clearMocks`
defaults to `true` in Vitest 5; `restoreMocks: true` also restores spies, while `vi.restoreAllMocks()`
restores `vi.spyOn` implementations but neither clears history nor restores automocks — reset or
reconfigure those explicitly. Use `vi.doMock` + dynamic import for late binding; a same-file internal
call cannot be mocked externally — inject it.

Bad:

```ts
vi.mock("./formatter.js");                 // mocking the unit under test
it("formats", () => { expect(formatPrice(1)).toBe(undefined); });
```

Good:

```ts
vi.mock(import("./mail.js"), () => ({ send: vi.fn() }));
it("emails the invoice", async () => {
  await issue(invoice);
  expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: invoice.email }));
});
```

Preference order: real implementation → fake (in-memory) → stub (canned data) → mock (interaction).
Reserve mocks for dependencies that are slow, non-deterministic or have side effects you can't control.
If a test needs three or more mocks or complex framework mocking, move up to an integration or browser
test; never mock React, a router or third-party UI internals — mock the network boundary or inject the
dependency.

### V8. Snapshots small and intentional

No large or interpolated snapshots; prefer explicit assertions on the fields that matter.

Bad:

```ts
expect(render(<Page />)).toMatchSnapshot();   // 300-line snapshot nobody reviews
```

Good:

```ts
expect(screen.getByRole("heading")).toHaveTextContent("Orders");
```

### V9. No shared mutable fixtures; factories and paired teardown

Build data per test, use `test.extend` or paired hooks; restore global state, env stubs and fake timers;
keep `describe` nesting shallow. Install fake timers before code schedules work, advance them
asynchronously for promise callbacks, always restore real timers, and never mix them with uncontrolled
real waits.

Bad:

```ts
const sharedUser = { id: "1", cart: [] };
it("adds to cart", () => { sharedUser.cart.push("x"); });
```

Good:

```ts
const makeUser = () => ({ id: "1", cart: [] as string[] });
beforeEach(() => vi.useRealTimers());
afterEach(() => vi.restoreAllMocks());
```

Each test must pass alone and in any order; restore globals and timers in paired hooks.

### V10. `vi`, not `jest`; await async assertions; run without watch

Use the Vitest API, hoist `vi.mock` to the top, `await` every `.resolves`/`.rejects` (Vitest 5 fails
unawaited assertions), and always run `vitest run` (or `--no-watch`) from agents — watch mode hangs the
loop. `toThrow("")` matches any error message; use `/^$/` for an empty message. For exported generic or
library types, add `expectTypeOf` tests in `*.test-d.ts` and run `vitest --typecheck`; assert rejected
usage with `// @ts-expect-error -- reason`. On reruns use `--last-failed`; agents prefer the `minimal` or
`agent` reporter where available.

Bad:

```ts
expect(load(id)).resolves.toEqual(user);   // not awaited
jest.spyOn(repo, "get");
```

Good:

```ts
await expect(load(id)).resolves.toEqual(user);
vi.spyOn(repo, "get");
```

### V11. Respect the repository's test contract

Use the commands, scripts, globals, environment, setup files and aliases the repository already owns.
Do not add globals, a DOM environment, coverage, browser mode, new setup files or a suite-wide
environment change just to make one test pass; coverage stays opt-in. Run the narrowest established
command for the changed behavior first, broaden to the affected package suite only when shared setup or
contracts change, and reuse a passing result until new edits raise a new concern.

Bad:

```ts
// one DOM test switches the whole suite to jsdom, globals and setup files
export default defineConfig({ test: { environment: "jsdom", globals: true, setupFiles: "./setup.ts" } });
```

Good:

```ts
export default defineConfig({
  test: {
    projects: [
      { name: "unit", environment: "node" },
      { name: "dom", environment: "jsdom", include: ["**/*.dom.test.ts"] },
    ],
  },
});
```

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "It's just a test, internals are fine" | Tests coupled to internals break on refactors even when behaviour is unchanged. Assert observable outcomes. |
| "The test passes, that's enough" | A test that cannot fail (no assertion, conditional expect, `.only`) proves nothing. |
| "I'll mock everything to keep it fast" | Over-mocking tests the mock; prefer real → fake → stub → mock, and mock only at slow or non-deterministic seams. |
| "The snapshot is quick" | Large snapshots are unreviewed and break on every markup tweak; assert the fields that matter. |
| "A shared fixture saves setup" | Shared mutable state makes tests order-dependent; build per test with factories. |
| "Conditional expects handle branches" | A branch inside a test doubles paths; use `test.each` or separate tests. |
| "I need three mocks to test this page" | Complex mocking tests the mocks; move up to an integration/browser test or inject a seam. |
| "One test needs jsdom, so switch the suite" | Keep the repository test contract; use an existing DOM project or per-file environment. |
| "`toThrow(\"\")` checks for an empty message" | It matches any error message; use `/^$/`. |

## Red flags

- `.only`, `.skip`, `test.todo` or commented-out tests committed.
- Tests with no expectations, or `expect` inside conditionals or loops.
- Mocks of the unit under test, React/router/third-party UI internals, or three-plus mocks needed to make one test pass.
- Nested `vi.mock`/`vi.hoisted`, mock specifiers that differ from the production import, or unrestored automocks.
- Large or inline snapshots; assertions on private fields or method-call sequences.
- Shared module-level mutable data, unrestored fake timers or globals.
- Un-awaited `.resolves`/`.rejects`, `jest.*` calls, `toThrow("")`, watch-mode commands.
- Component tests querying CSS classes/test IDs first or using `fireEvent` instead of `userEvent`.
- Adding globals, jsdom, coverage, browser mode or suite-wide setup to fix one test.
- Vague names ("works", "handles errors") or duplicate titles.

## Verification

Run the loop first, then read the changed tests.

- [ ] Ran `npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts` for the change scope; every `FIX` item is resolved or justified.
- [ ] Checked all 11 rules, including judgement items v1 (behaviour vs internals), v2 (edge cases), v3 (names), v7 (mock boundaries), v11 (repository test contract).
- [ ] Each test is Arrange–Act–Assert, names one behaviour, and has one assertion concept; duplication that keeps tests readable is kept.
- [ ] Edge cases (empty/null/undefined/failure) are explicit; conditionals use `test.each` or separate tests.
- [ ] Mocks sit at seams with real > fake > stub > mock preference; Vitest 5 hoisting/file-scope/clearMocks/restore semantics are correct; fake timers and env stubs are restored; fixtures pass alone and in any order.
- [ ] Async assertions are awaited; snapshots are small; tests fail on a real regression (mutate one condition to confirm).
- [ ] Ran the repository's established test command (narrowest first, broaden only when shared setup changes; never watch mode); if the loop or runner could not run, said which checks were skipped.
- [ ] Repository test contract preserved: no new globals/DOM environment/coverage/browser mode/setup files added for one test; type-level tests added for exported generics.
- [ ] Structural findings name the move (extract factory, replace shared state, collapse conditional test), not just the smell.

## See also

Non-test typing and module rules: `typescript-maintainable-code` skill. Component tests: `react-maintainable-code` skill.
