# SSR, hydration and the server/client boundary

Read this when the app renders on the server: framework SSR, React Server Components, or a
server-first meta-framework. Client-rendering rules stay in `SKILL.md`; framework APIs live in
`references/nextjs.md` and `references/tanstack-start.md`.

This file owns rule **R14**. It is a reading rule — the loop's `deep` check (`--react-doctor`)
reports security-category findings as `r14`, everything else is review judgment.

## R14. Respect the server/client boundary

The server is the default; the client is an opt-in leaf. Mark boundaries explicitly, pass only what
the client needs, and treat every server entrypoint as a public endpoint.

### Mark boundaries at the smallest interactive leaf

- `"use client"` and `"use server"` are the first statement of the file or function. Only a shebang or
  comment may precede them.
- `"use client"` marks a module whose exports run in the browser. Put it on the interactive leaf
  (search box, menu, form control), not on the page or layout shell that renders mostly static UI.
- `"use server"` marks a Server Function mutation. It is not a read, not a Server Component, and not
  a place for side effects during render.
- No server-only exports (`metadata`, database helpers, secrets) from client files; no barrel files that
  mix client and server modules.
- Pass Server Components as `children` or props into Client Components when server-rendered UI must
  sit inside a client widget. Keep context providers in their own client module and render
  `{children}` inside.

Bad:

```tsx
"use client";

export const metadata = { title: "Orders" };

export default async function Page() {
  const orders = await db.orders.findMany();     // whole dataset crosses the boundary
  return <OrderTable orders={orders} />;
}
```

Good:

```tsx
// app/orders/page.tsx — Server Component
import { OrderFilter } from "./order-filter";
import { getOrderSummaries } from "@/data/orders";

export const metadata = { title: "Orders" };

export default async function Page() {
  const rows = await getOrderSummaries();
  return <OrderFilter statuses={rows.map((r) => r.status)} />;
}
```

### Pass minimal serialisable props across the boundary

Props become part of the RSC/Flight payload inlined in the HTML and refetched on navigation. Pass the
fields the client component renders, not whole database rows or DTOs with private fields. Never pass
class instances with methods, functions (except Server Functions used as actions), closures, or
secrets. Dates, Maps and Sets are supported by some serialisers but not all — stick to plain
primitives and objects unless the receiving layer documents support.

### Treat every server entrypoint as a public endpoint

A Server Function, server route or HTTP handler is reachable by a direct request, not just through the
UI. Route guards (`beforeLoad`, layouts, proxy redirects) are navigation UX, not the data security
boundary.

- Validate all input with a schema at the entrypoint; TypeScript types are not runtime validation.
- Authenticate and authorize inside the handler or middleware: check the session principal and
  ownership or tenant membership, not just that an identifier is well-formed.
- Centralise data access in a server-only Data Access Layer that returns safe, minimal DTOs; only the
  DAL reads `process.env`.
- Return only what the UI needs; never return raw ORM records.
- Rate limit expensive mutations (email, payments, bulk writes).
- No side effects during render: never delete cookies, write the database or revalidate caches while
  rendering. Mutations belong in an action or handler.
- Keep the framework's CSRF/same-origin protection enabled for server functions and actions; do not
  weaken its origin checks.

Bad:

```ts
"use server";

export async function getInvoices(teamId: string) {
  const session = await auth();
  if (!session) throw new Error("Unauthorized");
  // the ID is typed, not authorized; returns every column
  return db.invoice.findMany({ where: { teamId } });
}
```

Good:

```ts
"use server";

const Input = z.object({ teamId: z.string().uuid() });

export async function getInvoices(input: unknown) {
  const { teamId } = Input.parse(input);
  const session = await auth();
  if (!session) throw new Error("Unauthorized");
  if (!(await isTeamMember(session.user.id, teamId))) throw new Error("Forbidden");

  return db.invoice.findMany({
    where: { teamId },
    select: { id: true, total: true, status: true, dueAt: true },
  });
}
```

Pass Server Functions to `<form action>` for progressive enhancement, or call them in a Transition
outside forms. Return a typed result object instead of throwing for expected validation failures so
the form can render field errors (R13).

## Hydration: the first client render must match the server HTML

Hydration reuses server markup; a mismatch replaces the subtree and can drop user state. Make SSR
output deterministic.

- Do not read browser APIs (`window`, `localStorage`, `matchMedia`, `navigator`) during render or at
  module scope. Read them in an event or effect, or through `useSyncExternalStore` with a server
  snapshot, and gate browser-only widgets on hydration (a mounted flag, `<ClientOnly>`, or the
  framework's `useHydrated`).
- `Date.now()`, `new Date()`, `Math.random()` and locale or timezone formatting produce different
  values on server and client. Render a neutral placeholder until hydrated, or pass the server value
  down and format only where the environment is known.
- Use `useId()` for IDs referenced by `label` and `aria-*`, never random IDs.
- Fix invalid HTML nesting (`<div>` inside `<p>`, `<a>` inside `<a>`, `<button>` inside `<button>`):
  browsers repair it differently than React's tree, which guarantees a mismatch.
- Use `suppressHydrationWarning` only for intentional single-level differences such as a formatted
  timestamp, never to silence structural mismatches.
- When a whole widget cannot render on the server, use the framework's client-only escape: a client-only
  wrapper, `ssr: false` / `ssr: "data-only"` in TanStack Start, or a dynamic import without SSR.

Bad:

```tsx
function LocalTime() {
  const text = new Date().toLocaleTimeString();   // server and client can be a second apart
  return <time>{text}</time>;
}
```

Good:

```tsx
// useHydrated: false during SSR, true after hydration (or the framework's client-only helper)
function LocalTime() {
  const hydrated = useHydrated();
  return <time>{hydrated ? new Date().toLocaleTimeString() : "—"}</time>;
}
```

## Streaming and Suspense

- Wrap slow or request-time data in `<Suspense>` with a fallback that preserves layout (a skeleton of
  the same size), not a spinner in an empty page.
- Place boundaries per section so server-rendered chrome (header, nav, title) is never blocked by the
  slowest query; the fallback ships as part of the static shell.
- Start independent promises before awaiting, pass them down, and unwrap with `use()` inside a
  Suspense boundary or await in a child Server Component. Do not create a new promise on every render
  that restarts the request on rerender.
- Put an error boundary around each independent section so one failure does not blank the page.
- Fetch at the component that uses the data instead of awaiting every query at the page root.

```tsx
export default function Dashboard() {
  const stats = getStats();       // start both immediately
  const feed = getFeed();
  return (
    <>
      <Header />
      <Suspense fallback={<StatsSkeleton />}>
        <Stats promise={stats} />
      </Suspense>
      <Suspense fallback={<FeedSkeleton />}>
        <Feed promise={feed} />
      </Suspense>
    </>
  );
}
```

## Data flow and caching across the boundary

- Server data belongs to the framework's loader or server cache; do not mirror it into a client store.
- Dedupe per-request reads with the request cache (`React.cache` or the framework's loader cache) so
  several components share one query per request.
- Start independent reads in parallel; await them late.
- After a mutation, revalidate or invalidate the authoritative cache and re-read; do not update only
  local component state and leave the server list stale.
- Cache only public, non-personal data publicly; never set public cache headers on authenticated
  responses.

## Environment and secrets

- Only variables behind the framework's explicit public prefix reach the browser bundle
  (`NEXT_PUBLIC_` in Next.js, `VITE_` in TanStack Start). Everything else stays server-side.
- Read runtime environment inside the request handler, not at module scope: edge runtimes inject env
  per request, so module-level reads see `undefined` (and client bundles can inline them).
- Fail closed when a required secret is missing; never hardcode keys, tokens or connection strings.
- Mark modules that must never cross the boundary with `server-only` / client-only import markers so a
  wrong import fails at build or dev time instead of leaking data.

## Common rationalizations

| Rationalization | Reality |
|---|---|
| "I'll put `"use client"` at the page level" | That drags the whole subtree into the client bundle; mark the interactive leaf. |
| "The route guard protects this data" | Guards protect navigation UX; the endpoint is reachable directly. Authorize inside it. |
| "TypeScript types validate the input" | Types erase at runtime; parse and check the payload in the handler. |
| "A well-formed UUID means it's theirs" | Shape validation is not authorization; check membership before using the ID as a key. |
| "Passing the whole record is easiest" | Props are serialised into the HTML payload; pass only the fields used. |
| "Hydration warnings are harmless" | Mismatches throw away server markup and can drop state; render deterministically. |
| "Server Functions are internal, so input checks are optional" | Every Server Function is a public endpoint; validate and authorize inside it. |
| "Nothing sensitive, so a public cache header is fine" | Per-user responses in a shared cache leak one user's data to others. |
| "The action result updates the list locally, no need to revalidate" | A reload or another user still sees the old server data; invalidate the cache owner. |

## Red flags

- `"use client"` at a route or layout root, or server-only exports in a client file.
- Whole objects, full rows, class instances, closures or secrets passed to client components.
- `metadata` or `process.env` reads in a client file; secrets with a public env prefix.
- A server function, route or handler without schema validation and an ownership check.
- Side effects during render (cookie writes, database updates, cache revalidation).
- Unvalidated `teamId` / `userId` / tenant IDs used directly as query keys.
- Browser APIs or current time read at module scope or during render, causing hydration mismatches.
- One page-level Suspense or a blocking await at the page root hiding the whole page shell.
- Sequential awaits of independent requests; client-store copies of server data.
- Public cache headers on authenticated responses; unsupported serialisation types across the boundary.

## Verification

- [ ] Every `"use client"` sits at the smallest interactive leaf; no server-only exports in client files; no client/server barrels.
- [ ] Props crossing the boundary are minimal and serialisable; no full rows, class instances or secrets.
- [ ] Every server function, route or handler validates input and authorizes the session principal inside it; no side effects during render.
- [ ] Mutations revalidate or invalidate the authoritative cache; no server data mirrored into a client store.
- [ ] SSR HTML and first client render match; browser-only values are gated on hydration; `useId` is used for shared IDs.
- [ ] Independent reads run in parallel and stream behind per-section Suspense and error boundaries.
- [ ] Secrets stay server-side; runtime env is read inside handlers; only intentionally public values use the public prefix.
