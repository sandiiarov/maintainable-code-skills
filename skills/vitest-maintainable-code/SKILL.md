---
name: vitest-maintainable-code
description: "Write and review maintainable Vitest tests: 10 rules on behaviour over internals, edge cases, naming, conditionals, focused/disabled tests, mocking at seams, snapshots and fixtures, plus a zero-install test-file loop (vitest rules via a pinned oxlint config and typecheck). Use when writing, editing, or reviewing *.test.* / *.spec.* files, mocks, fixtures or snapshots."
---

# Vitest tests that stay maintainable

Tests pass and still rot: they assert internals, mock everything, skip edge cases, leak state between
runs, and pile on snapshots nobody reads. The default check runs only over test files and never needs
the repo's `node_modules`.

## Quality loop

Run from the repository under review; `<this-skill>` is this skill's directory:

```bash
node <this-skill>/scripts/maintain.mjs                    # whole repo test files
node <this-skill>/scripts/maintain.mjs --changed          # test files you edited
node <this-skill>/scripts/maintain.mjs --staged
node <this-skill>/scripts/maintain.mjs --commit [ref]
node <this-skill>/scripts/maintain.mjs --base origin/main
node <this-skill>/scripts/maintain.mjs --pr 42
node <this-skill>/scripts/maintain.mjs --files src/user.test.ts
node <this-skill>/scripts/maintain.mjs --json
```

It uses its own `references/lint.json` (TypeScript baseline + curated `vitest` plugin rules, applied
only to test files), never the repo's config, writes nothing, and needs no `node_modules` (typecheck
degrades to `partial` without them). Scopes are filtered to test files (`*.test.*`, `*.spec.*`,
`__tests__/`); a scope with no test files prints `no test files in scope`.

The report prints `FIX` (new in the change), `EXISTING` (already there), `CHECKS` and `RESULT`:
`clean`, `attention` (only existing findings or incomplete coverage) or `fix` (exit 1). Codes are this
skill's rule tags: `v1`..`v10`.

**The loop is a filter, not the review.** `lint` covers v4, v5, v6, v8, v9, v10; `typecheck` catches
typed mocks. v1 (behaviour vs internals), v2 (edge cases), v3 (names), v7 (mock boundaries) are
judgement — read the changed tests yourself against all 10 rules. Always run `vitest run` (never watch
mode) to confirm the suite actually executes.

## Guidelines

### V1. Test behaviour, not internals

If the internals changed but behaviour stayed correct, the test should still pass. Mock at the seam, not
the unit you are testing.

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
mocks; `restoreMocks: true` (clearMocks only clears calls — mockReset resets implementations);
`vi.mock` is hoisted, use `vi.doMock` + dynamic import for late binding; a same-file internal call
cannot be mocked externally — inject it.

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

Build data per test, use `test.extend` or paired hooks; restore global state and fake timers; keep
`describe` nesting shallow.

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

### V10. `vi`, not `jest`; await async assertions; run without watch

Use the Vitest API, hoist `vi.mock` to the top, `await` every `.resolves`/`.rejects`, and always run
`vitest run` (or `--no-watch`) from agents — watch mode hangs the loop.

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

## Review checklist

Run the loop first, then read the changed tests: is each test testing behaviour not internals; do edge
cases exist (empty/null/undefined/failure); are names short and behaviour-focused; is mocking limited to
seams with restore; are fixtures isolated; are async assertions awaited; are snapshots intentional?

## Sources

vitest.dev (Writing Tests with AI, Testing in Practice, Mock Functions, restoreMocks), Vitest 5 API
docs, oxlint vitest plugin rules, arXiv 2410.10628 (test smells in LLM tests), 2602.00409 (over-mocked
agent tests), 2609.05978 (VibeCheck), 2207.01047 (flaky tests in JavaScript).
