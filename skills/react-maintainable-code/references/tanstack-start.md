# TanStack Start and TanStack Router

Read this when the project uses `@tanstack/react-start` or `@tanstack/react-router`. The generic
boundary and hydration rules live in `references/ssr.md` (R14); client rules live in `SKILL.md`.
This file adds TanStack specifics: the isomorphic execution model, server functions, loaders,
selective SSR, environment boundaries, code splitting and server routes.

## Everything is isomorphic by default

Every module can end up in both the server and the client bundle, and route loaders run on the server
during SSR and on the client during navigation. There is no implicit server-only boundary.

- Database access, filesystem access, secret keys and Node-only APIs belong in `createServerFn` or
  `createServerOnlyFn`, never directly in a loader, component or module-scope helper.
- Browser-only code belongs in event handlers, effects, `createClientOnlyFn`, `<ClientOnly>`,
  `useHydrated`, or a route with `ssr: false`.
- When one symbol needs two implementations, use `createIsomorphicFn().server(...).client(...)`.
- Relative URLs belong to browser-only code. An isomorphic loader also runs during SSR, where
  `fetch("/api/...")` has no base URL — call a server function or use an absolute URL.
- Use `createServerOnlyFn` for utilities that must throw if called from the client, and
  `createClientOnlyFn` for browser utilities that must throw on the server.

Bad:

```tsx
// src/routes/posts.tsx — loader runs on server and client
export const Route = createFileRoute("/posts")({
  loader: async () => {
    const res = await fetch("/api/posts");     // relative URL fails during SSR
    return res.json();
  },
});
```

Good:

```tsx
import { createServerFn } from "@tanstack/react-start";

const listPosts = createServerFn({ method: "GET" }).handler(() => db.post.findMany());

export const Route = createFileRoute("/posts")({
  loader: () => listPosts(),
});
```

## Server functions (`createServerFn`)

Server functions are typed RPCs that run only on the server but can be called from loaders, components,
hooks and event handlers.

- Shape: `createServerFn({ method: "GET" | "POST" }).validator(schemaOrFn).handler(async ({ data }) => ...)`.
  Use `.validator(...)` — the current API.
- Inputs and outputs are checked as serialisable at the type level by default (`strict: true`);
  `FormData` is allowed for POST server functions and `Response` objects are allowed as return values.
  Set `strict: false` only when you know why.
- Call server functions directly from loaders. From components use `useServerFn` so the call is bound
  to the server function and error/redirect handling works.
- Server functions are public endpoints: authenticate and authorize inside `.handler()` or middleware.
  Route `beforeLoad` is navigation UX, not the data boundary. A parsed ID is a shape check, not
  authorization — check membership against the session principal.
- Cache-coherent mutations: await the write, then invalidate the owner — `router.invalidate({ sync: true })`
  for loader data, `queryClient.invalidateQueries(...)` for TanStack Query data. Do not update only
  local component state.
- Throw `redirect({ to })` or `notFound()` from the handler for control flow; throw `Error` for
  failures. Do not emit `Cache-Control: public` on authenticated responses.
- Server functions are same-origin RPC. Start installs `createCsrfMiddleware()` automatically unless
  `src/start.ts` exists — if you define `src/start.ts`, register it explicitly in
  `requestMiddleware`. Requests without `Sec-Fetch-Site`, `Origin` or `Referer` are rejected by
  default.
- Middleware order is type-checked: `middleware()` → `validator()` → `client()` → `server()`. A
  shape-validated `sendContext` value is still client input — re-check access in the server part.
- Server-only request helpers (`getRequest`, `getRequestHeader`, `setResponseHeader`, `setCookie`, …)
  come from `@tanstack/react-start/server` and must be called inside the active request.
- Do not use `"use server"`, `getServerSideProps` or Next/Remix server patterns. For endpoints
  called from outside the app, use server routes.

Bad:

```tsx
export const getOrders = createServerFn({ method: "GET" })
  .validator((teamId: string) => teamId)
  .handler(async ({ data: teamId }) => {
    // teamId arrives from the browser; valid string is not authorization
    return db.order.findMany({ where: { teamId } });
  });
```

Good:

```tsx
import { z } from "zod";

const TeamInput = z.object({ teamId: z.string().uuid() });

export const getOrders = createServerFn({ method: "GET" })
  .validator(TeamInput)
  .handler(async ({ data }) => {
    const session = await requireSession();
    if (!(await isTeamMember(session.user.id, data.teamId))) throw new Error("Forbidden");
    return db.order.findMany({
      where: { teamId: data.teamId },
      select: { id: true, total: true, status: true },
    });
  });
```

## Route loaders and routing

- Loaders are isomorphic. Do not call React hooks in `loader` or `beforeLoad`; do not put server-only
  code in them.
- `beforeLoad` runs before `loader`, parent `beforeLoad` before children's; throwing in a parent
  prevents all children from loading.
- Loaders do not receive search params directly. Declare the ones that affect the cache key with
  `loaderDeps` and return only the fields the loader uses, not the whole search object.
- `staleTime` defaults to 0 (data reloads in the background on re-match); set `staleTime`/`gcTime` per
  route or `defaultStaleTime` on the router when data can be reused. Changing `loaderDeps` reloads
  regardless of `staleTime`.
- Pending UI: `pendingComponent`, `pendingMs` (default 1000) and `pendingMinMs` (default 500).
- Errors and 404: `errorComponent`, `notFoundComponent`; use `notFound()` for missing resources. Do
  not use deprecated `NotFoundRoute` — it breaks `notFound()` and `notFoundComponent`. `useLoaderData`
  can be undefined inside `notFoundComponent`; use params, search or route context.
- Error recovery: call `router.invalidate()` so the loader re-runs and the error boundary clears;
  `reset()` alone does not reload data.
- Shared context: `createRootRouteWithContext<Context>()({ ... })` is a factory — call it twice.
- In split files use `getRouteApi("/posts")` for typed hooks instead of importing `Route`.

```tsx
export const Route = createFileRoute("/posts")({
  validateSearch: (search) => ({
    offset: Number(search.offset) || 0,
    limit: Number(search.limit) || 10,
  }),
  loaderDeps: ({ search: { offset, limit } }) => ({ offset, limit }),
  loader: ({ deps }) => listPosts(deps),
  staleTime: 10_000,
  pendingComponent: () => <PostListSkeleton />,
  errorComponent: ({ reset }) => <ErrorView onRetry={reset} />,
});
```

## Selective SSR and prerendering

- `ssr: true` (default): `beforeLoad` and `loader` run on the server and the component renders on the
  server.
- `ssr: false`: skips server `beforeLoad`/`loader` and server rendering; the loader runs on the client
  only. Use it when the loader itself needs browser APIs.
- `ssr: "data-only"`: `beforeLoad`/`loader` run on the server, the component renders on the client only
  — the right default for canvas, map or editor pages whose data is still useful during SSR.
- `ssr: ({ params }) => ...` chooses per request; children can only become more restrictive than their
  parent (`true` → `"data-only"`/`false`, never the reverse).
- `defaultSsr` in `src/start.ts` changes the app-wide default; `prerender` in the vite config generates
  static pages at build time.
- Do not use `ssr: false` to hide server-only work: put that work in `createServerFn` and let the
  loader call it.

```tsx
export const Route = createFileRoute("/canvas")({
  ssr: "data-only",
  loader: () => loadCanvasState(),       // runs on the server; private reads go through createServerFn
  component: CanvasPage,                 // renders in the browser only
});
```

## Environment and import boundaries

- Only `VITE_`-prefixed variables reach the client bundle. Server secrets must not use that prefix.
- Read `process.env` inside `.handler()` or another per-request function, never at module scope: edge
  runtimes such as Cloudflare Workers inject env per request, so module-level reads are `undefined`
  even on the server.
- To expose a server value to the client, return only public values from a server function or pass them
  through loader data.
- Import protection: name files `*.server.ts` / `*.client.ts`, or add a side-effect marker
  `import "@tanstack/react-start/server-only"` / `import "@tanstack/react-start/client-only"`. Both
  markers in one file is an error, type-only imports are ignored, production builds error on a wrong
  import, and dev serves a proxy mock so the app keeps running while you fix the graph.
- Type environment variables with `ImportMetaEnv` for `VITE_` values and `NodeJS.ProcessEnv` for server
  values so typos fail at compile time.

## Code splitting

- Never `export` component functions from route files: the route file stays in the main bundle, so
  exports there defeat code splitting. Keep route files to `createFileRoute` config and move
  components to their own modules.
- In split files, read typed hooks through `getRouteApi("/path")`; importing `Route` from the route
  module pulls the whole route back into the main bundle.
- Manual splitting puts non-critical parts in `posts.lazy.tsx` via
  `createLazyFileRoute("/posts")({ component, errorComponent, pendingComponent, notFoundComponent })`, while
  `posts.tsx` keeps `loader`/`beforeLoad`. Never split the loader away from route config — it adds a
  second async hop.
- The root route is never split. Automatic splitting groupings can be tuned globally with
  `defaultBehavior` or per route with `splitBehavior`.

## Server routes

Use server routes when callers need a plain HTTP contract: webhooks, external clients, non-JSON
responses, or endpoints outside the Start app. For data used only inside the app, use a server
function from the loader.

- Define them in `src/routes/api/...` with `createFileRoute("/api/...")({ server: { handlers: { GET, POST } } })`.
  The same file can also define a UI route.
- Validate and authorize inside each handler; await `request.json()` / `request.formData()` and
  validate the shape. TypeScript response types are not runtime validation.
- Do not call your own server route from a loader; extract the business operation into a server-only
  service and call it from both the route and a server function.
- Return proper status codes and only the fields callers need.

```ts
export const Route = createFileRoute("/api/issues")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const session = await requireSession(request);
        if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return Response.json(await listIssues(session.user.id));
      },
    },
  },
});
```

## React Server Components (experimental)

Only apply this when `tanstackStart({ rsc: { enabled: true } })` is configured.

- Treat RSCs as fetchable Flight payloads. `renderServerComponent` returns a renderable fragment with
  no slots; use `createCompositeComponent` when client-provided `children`, render props or component
  props are needed.
- Values crossing the boundary must be Flight-serialisable; Start's custom serialisation does not
  apply inside RSCs. Do not inspect, map or clone `props.children` on the server — convert to a render
  prop instead.
- Choose the cache owner deliberately: route-described data lives in the Router cache, independent key
  spaces in TanStack Query. Refresh with `router.invalidate()` or `queryClient.invalidateQueries(...)`.
  Query-cached RSC values need `structuralSharing: false`.
- Mutations stay explicit `createServerFn({ method: "POST" })` calls.

## TanStack Router without Start

- TanStack Router is client-first: loaders run on the client unless SSR is enabled through Start.
  Manual SSR APIs are experimental and share internals with Start; use Start for production SSR.
- Use a shared router factory (`createRouter({ routeTree })`) and register its type so links, params
  and search are typed.
- Do not generate Next.js or Remix patterns (`getServerSideProps`, `"use server"`, server-only loaders).

## Common mistakes

| Mistake | Fix |
|---|---|
| Database or secret access in a loader | Put it inside `createServerFn` and call that from the loader. |
| `fetch("/api/...")` in an isomorphic loader | Call a server function or use an absolute URL. |
| Trusting `beforeLoad` to protect data | Authorize inside the server function, middleware or server route. |
| Shape-validated ID used as a query key | Re-check session membership for the ID. |
| Module-level `process.env` reads | Read env inside `.handler()` or a per-request function. |
| `VITE_` prefix on a secret | Prefix only public values; keep secrets unprefixed server-side. |
| Exporting component functions from route files | Move components to their own modules; use `getRouteApi`. |
| Importing `Route` in split files | Use `getRouteApi("/path")` for typed hooks. |
| Mutation updates local state only | `router.invalidate()` or invalidate the Query cache after the write. |
| Using `NotFoundRoute` | Replace with `notFoundComponent` / `notFound()`. |
| Using `ssr: false` to avoid server errors | Fix the boundary with `createServerFn` or `ssr: "data-only"`. |
| Using `"use server"` or `getServerSideProps` | Use `createServerFn` or server routes. |
| `viteReact()` registered before `tanstackStart()` | Register `tanstackStart()` first in `vite.config.ts`. |

## Red flags

- Loader or `beforeLoad` touching the database, filesystem or `process.env` directly.
- Server function without validation and an ownership or session check; shape validation treated as auth.
- `"use server"`, `getServerSideProps`, `next/...` imports or other Next/Remix patterns.
- Relative `fetch` in a loader; browser APIs in isomorphic code without an environment guard.
- Module-scope `process.env` reads; secrets with the `VITE_` prefix.
- Component functions exported from a route file; `import { Route }` inside a `.lazy.tsx` file.
- Mutations that never invalidate the router or Query cache; `reset()` used as error recovery.
- `ssr: false` on a route whose loader still needs server-only data.
- Server routes without auth, body validation or proper status codes.

## Verification

- [ ] Loaders contain no server-only code; all private reads and writes go through `createServerFn`.
- [ ] Every server function validates input and authorizes the session principal; `beforeLoad` is not treated as authorization.
- [ ] Mutations invalidate the router or Query cache; error components call `router.invalidate()`.
- [ ] `process.env` is read per request, only public values use `VITE_`, and server/client markers sit on sensitive modules.
- [ ] Selective SSR modes are intentional (`ssr: "data-only"` for browser-only widgets with server data).
- [ ] Route files export no components; split files use `getRouteApi`; no `Route` imports in lazy files.
- [ ] Full-stack path verified: initial SSR load, client navigation, mutation plus reload, a direct anonymous request to each private server function or server route, and the production build.
