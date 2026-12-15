---
name: typescript-maintainable-code
description: "Write and review TypeScript that stays maintainable: bad/good style rules plus a zero-install quality loop that reports what a change introduced. Use when writing, refactoring, or reviewing .ts/.tsx — shaping state and types, picking a data structure, handling errors or promises, splitting a function, or judging whether agent-written code is actually good. Targets TypeScript 6/7 defaults and prefers the standard library to hand-rolled helpers. Framework conventions (React, Vue, Next, Nest) belong to their own skills."
---

# TypeScript that stays maintainable

`strict` stops crashes; it does not stop slop. Structural typing, optional fields, index
signatures and `as` let duplicated, unchangeable code compile clean and pass tests. These rules
are the taste the compiler cannot enforce. Follow them in new code **and** in edits; where the
repo's conventions differ, the repo wins — but say so instead of drifting silently.

## Quality loop

The skill ships its own loop. It uses `references/lint.json` and `references/metrics.json`, never reads
the repo's own lint or analysis config, writes nothing to the repo, and needs no `node_modules`. It
runs over the whole repo or over exactly the change under review:

```bash
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts                    # whole repo
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --changed          # what you just edited (staged + unstaged + untracked)
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --staged           # index vs HEAD, before committing
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --commit [ref]     # one commit vs its parent (default HEAD)
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --base main        # this branch vs main
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --pr 42            # a GitHub pull request (via gh)
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --files a.ts b.ts  # explicit files
npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts --json             # machine-readable
```

Run it from the repository under review; `<this-skill>` resolves to this skill's directory (installed:
`~/.agents/skills/typescript-maintainable-code`).

Use a scope whenever reviewing — "review this commit", "review this branch against main", "review
PR 42", "check what I changed". Every step narrows to the same file set: the lint step sees only those
files, the metrics step is filtered to them, the change audit reads the same diff, and the typecheck
reports only issues in them (with the repo-wide count beside it). Untracked files are linted but are
absent from the audit diff. `--type-aware` adds the type-aware rules when the repo's types resolve.

Each step degrades on its own and says so. `typecheck` is the only checker for rules 1, 5, 11 and 30:
it runs the repo's own tsconfig read-only, then a strict overlay (`noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`) as an advisory gap count — fix gaps in changed code, not repo-wide. It is
trustworthy only when the repo's dependencies are installed; a run without `node_modules` is
`partial`, never "clean". `lint` covers rules 6, 7, 12, 13, 14, 16, 18, 21, 23, 24 and 26, and labels
every finding with the guideline number it defends. `metrics` ranks where rules 12 and 13 matter
most; the change audit reports only what a change introduced.

Rules sit at `warn` so the tools themselves never gate; the report decides. It prints `FIX` (a finding
inside the diff, or in a new or untracked file), `EXISTING` (a finding in a touched file that the change
did not create), `HOTSPOTS` (most complex functions), `CHECKS` (one line per tool, with `ok`,
`partial`, `skipped` or `issues`) and a closing `RESULT`: `clean`, `attention` (only existing findings or
incomplete coverage) or `fix` (something new to fix; exit code 1). In review, fix `FIX`; mention an
`EXISTING` item only when it sits in the function you changed.

**The loop is a filter, not the review.** Mechanical checks cover about half the guidelines: `lint`
(rules 6, 7, 12, 13, 14, 16, 21, 24), `lint --type-aware` (10, 11, 18, 23, 26), `metrics` (12, 13 as
ranked hotspots) and `typecheck` (1, 5, 30 — only for the types you wrote). Rules 2, 3, 4, 8, 9, 15,
17, 19, 20, 22, 25, 27, 28, 29 and 31 have no mechanical check at all. After the loop, always read the
changed code yourself — the diff or the scope files — against all 31 rules, starting where `FIX` and
`HOTSPOTS` point.

If the loop cannot run (no Node, no network for `npx`), say which step was skipped and fall back to
the repo's own checks. Never report a check as passing that did not run.

Check after each function or slice, not at the end: find the one function far more complex,
deeper or longer than its neighbours and simplify it while it is fresh. **Do not hill-climb** —
complexity scores track comprehension only loosely, so they point at code worth a second look, not
at a score to lower. Splitting a function or spreading logic around to move a metric makes the code
worse. Gating *new* findings in CI is fine; attaching a target number to a person or a merge is not.

## Guidelines

### 1. Model state as a discriminated union

Flags and optional fields permit combinations that cannot happen.

```ts
// Bad
interface State { loading: boolean; data?: User; error?: Error }

// Good
type State =
  | { status: "loading" }
  | { status: "ready"; data: User }
  | { status: "failed"; error: Error };
```

### 2. Use a closed type for fixed sets — `as const`, not `enum`, not `string`

`enum` emits a runtime object and blocks `erasableSyntaxOnly`; `string` accepts typos.
`keyof typeof` gives the **keys**; when the serialized codes are the contract, derive the value
union instead (`(typeof X)[keyof typeof X]`) so keys and wire values cannot drift.

```ts
// Bad
function retry(order: Order, mode: string) {}        // "linera" compiles

// Good
const RETRY = { none: "none", linear: "linear", backoff: "backoff" } as const;
type Retry = (typeof RETRY)[keyof typeof RETRY];
function retry(order: Order, mode: Retry) {}
```

### 3. Derive types from values; do not restate them

```ts
// Bad
type Plan = "free" | "pro";
const PLAN_PRICE: Record<string, number> = { free: 0, pro: 20 };

// Good
const PLAN_PRICE = { free: 0, pro: 20 } as const;
type Plan = keyof typeof PLAN_PRICE;
const price = (p: Plan) => PLAN_PRICE[p];
```

### 4. Parse at the boundary; never cast to a type you have not checked

`as` is a claim, not a conversion. Validate where data enters, then trust the type inside.
Check the refinements that matter (`id` is a UUID, `end > start`), not only the shape, and derive
the type from the schema so the two cannot drift. Apply the same boundary to environment variables:
parse `process.env` once at startup into a typed config object and fail fast, rather than reading
`process.env.X` throughout the code. Strip or reject unknown keys when parsing input objects — never
write a raw request body or third-party payload to storage as-is.

```ts
// Bad
const cfg = JSON.parse(raw) as Config;

// Good
const cfg: Config = ConfigSchema.parse(JSON.parse(raw));   // zod / valibot / arktype
```

### 5. Use `satisfies` to check without widening

An annotation erases the literal types callers rely on. `satisfies` is compile-time only: it
proves nothing about data that arrives at runtime, so rule 4 still applies.

```ts
// Bad
const routes: Record<string, string> = { home: "/", user: "/u/:id" };
routes.hom;                                          // compiles, undefined

// Good
const routes = { home: "/", user: "/u/:id" } satisfies Record<string, string>;
routes.hom;                                          // error: no such property
```

### 6. Narrow instead of asserting: `unknown` → guard → type

Reach for `as`, `!` or `any` only after that ladder fails, and never to silence a real possibility.
Put reusable narrowing in a type guard (`x is T`) or assertion function (`asserts x is T`). Do not
launder casts: `xs.filter(Boolean) as T[]` still lies about what `filter` kept — use a predicate
(`xs.filter((x): x is T => x !== null)`) or `flatMap`. `as unknown as T` is the same unchecked claim
twice and is reserved for fixtures or typed adapters.

```ts
// Bad
const first = items[0]!.id;                          // noUncheckedIndexedAccess warned you
const name = (payload as User).name;

// Good
const [first] = items;
if (!first) throw new EmptyResult("items");
if (!("name" in payload) || typeof payload.name !== "string") throw new BadPayload("name");
const name = payload.name;
```

### 7. Avoid `any`; contain it when you cannot

`any` switches checking off for everything it touches, silently. Untyped JavaScript or a file
mid-migration may force one: keep it inside a single adapter, comment why, and never let it reach
a public type.

```ts
// Bad
function handle(event: any) { event.target.value.trim(); }

// Good
const isInput = (t: EventTarget | null): t is HTMLInputElement => t instanceof HTMLInputElement;
function handle(event: Event) {
  if (!isInput(event.target)) return;
  event.target.value.trim();
}
```

### 8. Prefer the standard library to hand-rolled code

```ts
// Bad
const byDept: Record<string, Employee[]> = {};
for (const e of staff) (byDept[e.dept] ??= []).push(e);
const copy = JSON.parse(JSON.stringify(config));     // loses Date, Map, undefined

// Good
const byDept = Object.groupBy(staff, (e) => e.dept);  // null-prototype object
const byTeam = Map.groupBy(staff, (e) => e.team);     // non-string keys
const copy = structuredClone(config);
```

`Object.groupBy` returns a **null-prototype** object: property access works, `hasOwnProperty`
does not — use `Object.hasOwn` or `Object.entries`.

Also reach for `toSorted`/`with`/`at`/`findLast`, `Object.entries`/`fromEntries`,
`[...new Set(xs)]`, `Set.prototype.union/intersection/difference`, `replaceAll`,
`Intl.NumberFormat`/`DateTimeFormat`, `AbortSignal.timeout`, `Promise.withResolvers`,
`Array.fromAsync`, `Object.hasOwn` before writing a helper.

### 9. Use `Map`/`Set` for dynamic keys

Objects accept prototype keys, carry no key type, and lose insertion order guarantees. But a `Map`
is not free: `JSON.stringify(new Map())` is `{}`, object keys compare by reference, and a small
object can beat it for a handful of string keys.

```ts
// Bad
const counts: Record<string, number> = {};
if (counts[key]) {}                                  // "constructor" is truthy

// Good
const counts = new Map<string, number>();
counts.set(key, (counts.get(key) ?? 0) + 1);
if (Object.hasOwn(record, key)) {}                   // own properties only
```

Use `Record<K, V>` for a closed key set and `Map` for dynamic keys; avoid index signatures on domain
types. For untrusted keys, never assign `obj[userKey] = ...` without an allow-list — use a `Map` or
`Object.create(null)` instead.

### 10. Replace `if`-chains over a union with a total lookup

If the branches are a mapping, write the mapping: a missing key becomes a compile error.

```ts
// Bad
function hex(c: Color): string {
  if (c === "red") return "#f00";
  if (c === "green") return "#0f0";
  return "#000";                                     // silently wrong on a new colour
}

// Good
const HEX: Record<Color, string> = { red: "#f00", green: "#0f0" };
const hex = (c: Color) => HEX[c];
```

### 11. Make `switch` exhaustive with `assertNever`

A `default` fallback turns "new variant" into a silent behaviour change.

```ts
// Bad
switch (s.status) {
  case "loading": return "…";
  case "ready": return s.data.name;
  default: return "unknown";
}

// Good
const assertNever = (x: never): never => { throw new Error(`unhandled: ${JSON.stringify(x)}`); };
switch (s.status) {
  case "loading": return "…";
  case "ready": return s.data.name;
  case "failed": return s.error.message;
  default: return assertNever(s);
}
```

### 12. Exit early instead of nesting

`if (!x) return` and an early `throw` keep the main path flat. Cleanup outranks the style: a guard
must not skip a release — use `using` or `finally` instead of returning past a resource.

```ts
// Bad
function domain(emails: Map<string, string>, id: string): string | undefined {
  const email = emails.get(id);
  if (email) {
    const at = email.lastIndexOf("@");
    if (at > -1) return email.slice(at + 1); else return undefined;
  } else return undefined;
}

// Good
function domain(emails: Map<string, string>, id: string): string {
  const email = emails.get(id);
  if (email === undefined) throw new UnknownId(id);
  const at = email.lastIndexOf("@");
  if (at < 0) throw new BadEmail(email);
  return email.slice(at + 1);
}
```

### 13. Split where the seam has a name, not to shrink a function

Mechanical splitting trades one long function for three shallow ones plus a trail of indirection.
Extract when the block has its own contract, its own effect boundary, or its own test — not
because the function crossed some line count.

```ts
// Bad — parse, validate, price and timestamp in one loop
async function importCsv(file: string) {
  const out = [];
  for (const row of (await readFile(file, "utf8")).split("\n")) {
    const [name, email, plan] = row.split(",");
    if (!name || !email?.includes("@")) continue;
    out.push({ name, email, plan, price: plan === "pro" ? 20 : 0, at: Date.now() });
  }
  return out;
}

// Good
async function importCsv(file: string): Promise<Subscriber[]> {
  const text = await readFile(file, "utf8");
  return text.split("\n").flatMap((row) => parseRow(row) ?? []);
}
```

### 14. Take `readonly` input and return new values

Mutating a caller's array or object is action at a distance. So is a row of independent "if this,
`push` into the accumulator" blocks: the branches multiply, so build the rows first and let
`filter`/`map` do the selecting.

```ts
// Bad
function applyDiscounts(orders: Order[]): Order[] {
  orders.sort(byTotal);                               // mutates the caller's array
  orders[0]!.label = "cheapest";
  return orders;
}

// Good
function withDiscounts(orders: readonly Order[]): Order[] {
  return orders.toSorted(byTotal).map((o, i) => (i === 0 ? { ...o, label: "cheapest" } : o));
}
```

### 15. Push side effects to the edges

The core stays testable without mocks, and "what talks to the world" is visible in one place.
Be honest about purity: a function that reads the clock, logs, draws randomness or launches
untracked async work is an effect, wherever it sits.

```ts
// Bad
async function createUser(input: Input) {
  const user = normalize(input);
  await db.insert(user);
  await mail.send(user.email);
  metrics.increment("users");
  return user;
}

// Good
const planUser = (input: Input): { user: User; email: WelcomeEmail } => { /* pure */ };

async function createUser(input: Input) {
  const { user, email } = planUser(input);
  await db.insert(user);
  await mail.send(email);
  metrics.increment("users");
  return user;
}
```

### 16. Throw `Error` subclasses with `cause`; never swallow

`catch (e) { console.log(e) }` loses the failure; so do `null` and `-1` sentinels.

```ts
// Bad
try { await save(order); } catch (e) { console.log("save failed", e); }

// Good
class SaveFailed extends Error {
  constructor(orderId: string, options?: ErrorOptions) {
    super(`could not save order ${orderId}`, options);
  }
}
try { await save(order); } catch (cause) { throw new SaveFailed(order.id, { cause }); }
```

`catch` variables are `unknown` under `strict`: narrow with `instanceof` before use, and remember
that a thrown value need not be an `Error` (`cause` included) — normalize at the boundary
(`err instanceof Error ? err : new Error(String(err))`). Catch only what you can handle — no bare
`catch {}`. Give domain error classes a stable literal `name` (and `code` when callers branch); never
match on message strings. Log with context or rethrow.

### 17. Return a result union where failure is expected

Exceptions are for broken invariants; when "no" is a normal answer, put it in the type.

```ts
// Bad
function parseQuantity(raw: string): number { return Number(raw); }   // NaN flows onward

// Good
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parseQuantity(raw: string): Parsed<number> {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: "must be a positive integer" };
  return { ok: true, value: n };
}
```

Tag the union (`ok`, `status`) and keep the failure vocabulary explicit: `T | Error | undefined`
lets callers skip the branch and makes absence indistinguishable from failure. Prefer the plain
union; reach for `neverthrow` or `Effect` only when the project already does.

### 18. Account for every promise

An unawaited promise loses its rejection and its ordering.

```ts
// Bad
for (const id of ids) save(id);                       // floating: errors vanish
items.forEach(async (item) => { await save(item); }); // returns before saving finishes

// Good
await Promise.all(ids.map((id) => save(id)));
void save(backgroundId).catch((cause) => logger.error({ cause }, "background save"));
```

Detached work needs an owner and a way out: pass an `AbortSignal` down, and never use bare `void`
without a `.catch` — it converts a rejection into silence. Cancellable APIs accept an `AbortSignal`
and honor it; abort on teardown or timeout.

### 19. Run independent work in parallel

`allSettled` when partial failure is acceptable, `all` when it is not.

```ts
// Bad
const user = await getUser(id);
const org = await getOrg(id);                          // independent, waits anyway

// Good
const [user, org] = await Promise.all([getUser(id), getOrg(id)]);
const results = await Promise.allSettled(urls.map(fetchPage));
const pages = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
```

Start independent requests early and await late; move `await` into the branch that actually needs the
value. When work has partial dependencies, chain only the dependent step after its prerequisite instead
of serializing everything.

### 20. Dispose with `using` / `await using`

`using` calls `[Symbol.dispose]`, `await using` calls `[Symbol.asyncDispose]`, in reverse order.

```ts
// Bad
const db = await openDb(url);
try { await migrate(db); } finally { await db.close(); }

// Good
await using db = await openDb(url);                    // closes on every exit path
await migrate(db);
```

Needs a disposer (`[Symbol.dispose]`/`[Symbol.asyncDispose]`), runtime support, and `lib` including
`esnext.disposable` — check all three before relying on it.

### 21. Pick one absence channel per boundary

Inside your own code prefer `undefined`. Foreign APIs hand you `null` — convert once at the edge.
A function that returns `User | null | undefined` forces every caller to handle both, and hides
which one means "absent".

```ts
// Bad
function findUser(id: UserId): User | null | undefined;

// Good
function findUser(id: UserId): User | undefined;
const row = (await pg.maybeOne(sql)) ?? undefined;      // convert null at the edge
```

### 22. Delete wrappers that only forward; keep the ones that add a contract

Deletion test, asked as a question rather than a command: what disappears if this goes? If nothing
— no validation, authorization, error translation, retry, tracing, or stable boundary around a
vendor API — delete it. If something does, the wrapper is the seam and it stays.

```ts
// Bad — one caller, no policy, no invariant
export const getOrder = (id: string) => orders.get(id);

// Good — earns its place by enforcing something
export function getOrderOrThrow(id: OrderId): Order {
  const order = orders.get(id);
  if (!order) throw new NotFound("order", id);
  return order;
}
```

### 23. One generic function instead of copies

`const` type parameters keep the literal and tuple inference an annotation would widen. A type
parameter must relate two types; if it appears once, drop it. And `const` is inference control, not
immutability — it does not freeze anything. Prefer built-in utility types (`Partial`, `Pick`, `Omit`,
`Record`, `ReturnType`, `Awaited`) to hand-rolled equivalents, and derive types from one source of
truth. Constrain each type parameter only as narrowly as the body needs; name one `T` and several
descriptively (`TKey`, `TValue`). Use `NoInfer<T>` when an argument would otherwise widen inference,
and keep type-level code (mapped, conditional, `infer`, recursive types) simple, named and bounded — it
must earn its complexity. Test non-trivial generic types with `expectTypeOf` in `*.test-d.ts` and run
`vitest --typecheck`; assert rejected usage with `// @ts-expect-error -- reason`.

```ts
// Bad
function firstString(xs: string[]): string | undefined { return xs[0]; }
function firstNumber(xs: number[]): number | undefined { return xs[0]; }

// Good
function first<T>(xs: readonly T[]): T | undefined { return xs[0]; }
function tuple<const T extends readonly unknown[]>(xs: T): T { return xs; }
const t = tuple(["a", 1]);                              // ["a", 1], not (string | number)[]
```

### 24. Deep modules: small interface, large implementation, no cycles

An interface as complicated as the body pays for indirection and returns nothing. Feature logic
in shared `utils` is the usual first cycle.

```ts
// Bad — src/billing/internal/db.ts imported by four unrelated features
export const pool = createPool(env.DATABASE_URL);

// Good — src/billing/index.ts is the whole seam
export { chargeCustomer, refund, listInvoices } from "./api.ts";
```

Cycles are a module-graph hazard — initialization order, live bindings, top-level `await` — not a
compiler error, and "large implementation" is not a goal: a big hidden body is often the problem.
A barrel is an API surface: curate what it re-exports and never `export *`.

The structure check reports cycles and boundary violations — the same thing an explicit dependency
policy enforces.

### 25. Brand identifiers that must not be crossed

`string` ids are mutually assignable; the compiler cannot see the swap.

```ts
// Bad
function linkAccount(userId: string, orgId: string) {}   // linkAccount(orgId, userId) compiles

// Good
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };
type UserId = Brand<string, "UserId">;
type OrgId = Brand<string, "OrgId">;
function linkAccount(userId: UserId, orgId: OrgId) {}
```

The brand is compile-time only. Construct ids through a validating function, because `as`, external
strings and unsafe deserialization all bypass it.

### 26. Use `??` for defaults

`||` treats `0`, `""` and `false` as missing.

```ts
// Bad
const port = config.port || 3000;                       // port 0 becomes 3000

// Good
const port = config.port ?? 3000;
```

### 27. Name after the domain, not the pattern

`I` prefixes and `Manager`/`Helper`/`Util`/`Impl` say nothing about what the thing owns.

```ts
// Bad
interface IUserManager { get(): IUserData }
class UserManagerImpl implements IUserManager {}

// Good
interface UserDirectory { find(id: UserId): Promise<User | undefined> }
class PostgresUsers implements UserDirectory {}
```

Name booleans as predicates (`isX`, `hasX`, `canX`, `shouldX`), treat acronyms as words (`HttpClient`,
`userId`), and use `#private` when privacy is real.

### 28. Comment what the type cannot say

Restating the signature is noise; the reason and the trap are the value. Prefer
`@ts-expect-error` with a reason over `@ts-ignore`, and never suppress with `any`. Document exported
APIs with the intent, edge cases and failure modes the types cannot state; give every `@deprecated` its
replacement; no JSDoc type tags in `.ts` files.

```ts
// Bad
/** Returns the user's name. */
function userName(u: User): string { return u.name; }

// Good
// Legacy rows store "First Last (Team)"; the badge shows only the first word.
const badge = displayName.split(" ").at(0) ?? displayName;
```

### 29. Test at the seam, named by behaviour

Tests that reach into internals lock in the implementation.

```ts
// Bad
it("works", () => { expect(new Service().cache.size).toBe(1); });

// Good
it("reuses the cached price for a repeated lookup", async () => {
  const prices = makeDirectory({ "sku_1": 500 });
  await prices.priceOf("sku_1");
  await prices.priceOf("sku_1");
  expect(prices.lookups).toBe(1);
});
```

### 30. Make the module contract explicit

TypeScript erases; what runs is `package.json` plus `module`/`moduleResolution`. An import of
`"./loader"` type-checks and then fails at runtime when the emitted specifier is `./loader.js`
under `nodenext`; a file that mixes `require` and `import` fails later still.

```jsonc
// Bad — no type, no exports: every consumer guesses the format
{ "main": "index.js" }

// Good
{ "type": "module", "exports": { ".": "./dist/index.js" } }
```

Keep one module format per package, import the emitted specifier, and let `module: nodenext` check
it. Export functions and consts, not `export let`.

### 31. Take an options object past two parameters or for boolean flags

Positional booleans at call sites are unreadable and easy to flip; wide positional APIs are hard to
extend. Use a named options object once a function takes more than two parameters or any boolean flag.

Bad:

```ts
fetchUser(id, true, false, 3000);
```

Good:

```ts
fetchUser(id, { includeInactive: true, retries: 0, timeoutMs: 3000 });
```

Export the options type when callers construct it, and require mandatory inputs as fields rather than
making every option optional.

## Project baseline

`strict` has been on by default since TypeScript 6.0, with `module: esnext`, a rolling `target`,
`noUncheckedSideEffectImports`, `rootDir: "."` and `types: []`. Still worth opting into:

```json
{
  "compilerOptions": {
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "verbatimModuleSyntax": true,
    "erasableSyntaxOnly": true,
    "module": "nodenext",
    "isolatedModules": true,
    "moduleDetection": "force"
  }
}
```

`erasableSyntaxOnly` bans `enum`, value namespaces and parameter properties — drop it if the repo
still uses them, and prefer rule 2's `as const` form. Avoid `baseUrl`: Node ignores `paths`; use
`package.json#imports` (`#/*`) for aliases. Keep `skipLibCheck: true` in apps. Pin one exact TypeScript
version per repository and make `tsc --noEmit` (or `tsc -b`) a blocking CI step — bundlers and
`node file.ts` do not type-check. For published packages, enable `isolatedDeclarations`, ship `.d.ts`
plus `declarationMap` behind a types-first `exports` map, and validate declarations with `attw` or
`tsd`.

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "It's typed, so it must be safe" | A cast (`as`, `!`) or unchecked `unknown` turns the check off exactly at the untrusted boundary. Parse instead. |
| "It works for the input I tested" | Unchecked input is a future runtime error; narrow with a guard and handle the failure path. |
| "The helper is only used twice" | Forward-only wrappers and copies multiply; one generic function or the standard library replaces them. |
| "I'll remove the old path after the migration" | Dead code confuses readers and agents; delete it now or keep one explicit shim with a removal condition. |
| "The branch chain is unavoidable" | Long `if`/`switch` chains over one union usually mean a missing lookup or an implicit type boundary. |
| "The types are the documentation" | Types state shape, not intent; name the domain concept and comment only what the type cannot say. |
| "A boolean flag is easier than an options object" | Positional booleans flip silently and block extension; an options object names each choice. |
| "I'll type the env var where I use it" | Validate `process.env` once at startup into a typed config so missing/invalid values fail fast. |

## Red flags

- `any`, `as`, `as unknown as T`, non-null `!` or a new `@ts-expect-error` without a guard or comment.
- Scattered `process.env.X` reads; raw request/third-party payloads written without stripping unknown keys.
- Positional boolean flags or four-plus positional parameters at a call site.
- Branch chains testing the same union/flag shape without a lookup or exhaustive `switch`.
- An `async` wrapper that only returns a promise; `await` in a loop over independent work.
- Swallowed `catch` blocks, thrown non-`Error` values, or lost `cause`.
- Concrete copies of a helper instead of one generic function.
- Optional fields that let callers construct invalid states.
- Newly exported functions/modules with no callers in the change.

## Verification

Run the loop first, then read the diff — the loop cannot see most of these.

- [ ] Ran `npx -y @oxc-node/cli@1.0.4 <this-skill>/scripts/maintain.ts` for the change scope; every `FIX` item is resolved or justified, and `EXISTING` is mentioned only in touched code.
- [ ] Checked all 31 rules, including the 15 with no mechanical check (2, 3, 4, 8, 9, 15, 17, 19, 20, 22, 25, 27, 28, 29, 31).
- [ ] No widened types (`any`, `as`, `as unknown as T`, `!`, unchecked `unknown`, string where a union exists); illegal states are not representable; env and input objects are parsed once at startup/edges.
- [ ] Promises are awaited or accounted for, errors are preserved with `cause` and a stable `name`/`code`, and independent work starts early and runs in parallel.
- [ ] A standard-library call, built-in utility type or one constrained generic replaced avoidable hand-rolled code; no forward-only wrapper, `export let` or dead export was added; complex generics have type tests.
- [ ] Structural findings name the move (extract helper, make the type boundary explicit, collapse duplicate branches), not just the smell.
- [ ] If the loop could not run, said which checks were skipped and why; no check was reported as passing without running.

## See also

React components and hooks: `react-maintainable-code` skill. Styles and tokens: `css-maintainable-code` and `tailwind-maintainable-code` skills. Test files: `vitest-maintainable-code` skill.
