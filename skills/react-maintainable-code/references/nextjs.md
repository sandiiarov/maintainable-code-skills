# Next.js App Router

Read this when the project uses Next.js with the App Router (`app/` directory, Server Components).
The generic boundary and hydration rules live in `references/ssr.md` (R14); client rules live in
`SKILL.md`. This file adds Next.js specifics: boundary placement, data fetching, caching, Server
Actions, navigation and assets.

## Server Components first, client leaf last

- Server Components are the default in the App Router. Use them unless the component needs state,
  effects, event handlers, browser APIs, or a custom hook built on those.
- Put `"use client"` at the interactive leaf (search input, menu, filter, form field), not on a page
  or layout that also renders static chrome.
- Pass Server Components as `children` into Client Components (for example a server-fetched `<Cart>`
  inside a client `<Modal>`); the server child is rendered on the server and streamed into the client
  wrapper.
- Put context providers in their own `"use client"` module and render `{children}` inside it, then use
  the provider from the server layout.

Bad:

```tsx
"use client";

export default function Page({ posts }: { posts: Post[] }) {
  const [query, setQuery] = useState("");
  return (
    <main>
      <Logo />
      <input value={query} onChange={(e) => setQuery(e.target.value)} />
      <PostList posts={posts} />
    </main>
  );
}
```

Good:

```tsx
// app/posts/page.tsx — Server Component
import { Search } from "./search";

export default async function Page() {
  const posts = await getPosts();
  return (
    <main>
      <Logo />
      <Search />
      <PostList posts={posts} />
    </main>
  );
}

// app/posts/search.tsx
"use client";

export function Search() {
  const [query, setQuery] = useState("");
  return <input value={query} onChange={(e) => setQuery(e.target.value)} />;
}
```

Context provider:

```tsx
// app/theme-provider.tsx
"use client";

import { createContext, useState } from "react";

export const ThemeContext = createContext<"light" | "dark">("light");

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme] = useState<"light" | "dark">("light");
  return <ThemeContext value={theme}>{children}</ThemeContext>;
}
```

```tsx
// app/layout.tsx — Server Component
import { ThemeProvider } from "./theme-provider";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
```

## Props across the server/client boundary

- Props passed to Client Components must be serialisable by React. Functions and classes are rejected;
  Server Functions may be passed only as actions.
- Pass only the fields the client component uses — props are inlined into the RSC payload in the HTML
  and refetched on navigation. Map rows to the minimal shape in the Server Component.
- A client file cannot export `metadata`, `generateMetadata` or other server-only exports. Keep those in
  the server page or layout.
- For a third-party component that assumes browser APIs, create a small `"use client"` wrapper instead
  of marking its parent tree as client.
- Mark server-only modules with `import "server-only"` so a wrong import fails at build time. Only
  `NEXT_PUBLIC_`-prefixed environment variables reach the browser; keep everything else server-side.
  When passing complex objects to client components, consider React taint APIs
  (`experimental.taint: true` in `next.config.ts`) as a second line of defence, but still filter data
  in the access layer.

## Data fetching and streaming

- Fetch in async Server Components. Call your database or data layer directly instead of fetching your
  own Route Handlers over HTTP; Route Handlers are for Client Components, webhooks and external
  callers.
- `params` and `searchParams` are Promises: `const { id } = await params`.
- Request-time APIs (`cookies()`, `headers()`, `searchParams`, `params`) belong behind `<Suspense>` so
  the rest of the route can prerender; without Cache Components they opt the route (or the whole app,
  in the root layout) into dynamic rendering.
- Start independent requests early, await them late; use `Promise.all` for parallel work. Use
  `React.cache` for non-`fetch` reads (ORM, database) so components in one request share the result.
  Preload by calling the fetch function without `await` before blocking work.
- Stream with `<Suspense>` and meaningful skeletons, or `loading.tsx` for a route segment.
- Use `after()` from `next/server` for logging, analytics and other work that should run after the
  response.

Bad:

```tsx
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getUser(id);
  const posts = await getPosts(user.id);        // sequential: waits for user first
  return <Profile user={user} posts={posts} />; // whole page waits, no fallback
}
```

Good:

```tsx
import { Suspense } from "react";
import { cache } from "react";

const getUser = cache(async (id: string) => db.user.findUnique({ where: { id } }));

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const userPromise = getUser(id);
  const postsPromise = getPosts(id);            // both start immediately

  return (
    <>
      <ProfileHeader userPromise={userPromise} />
      <Suspense fallback={<PostListSkeleton />}>
        <PostList postsPromise={postsPromise} />
      </Suspense>
    </>
  );
}
```

## Caching with Cache Components

New Next.js 16 apps enable Cache Components and Partial Prefetching by default. In existing apps add
both to `next.config.ts`; set `partialPrefetching` explicitly:

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
```

- `"use cache"` at the top of an async function or component caches its return value. Pair every
  directive with `cacheLife` and tag it with `cacheTag` when the data will be invalidated later.
- Arguments and closed-over values become part of the cache key: different inputs produce separate
  entries. Do not put `"use cache"` at the top of a file unless every export should be cached.
- Request-time reads (`cookies`, `headers`, `searchParams`) cannot sit inside `"use cache"`. Read them
  inside a `<Suspense>` boundary for streaming, or use `"use cache: private"` to give a per-user result
  a lifetime.
- Module imports, synchronous file reads and pure computations are predictable and prerender
  automatically. Random values, timestamps and async reads during render need `"use cache"` or a
  `<Suspense>` boundary; the dev overlay flags these as blocking-prerender insights.
- Push async work deep into the tree so more of the page becomes part of the static shell: a
  synchronous layout, cached content and Suspense fallbacks ship as HTML and an RSC payload from the
  CDN, while runtime data streams in.
- Invalidate after mutations: `updateTag("posts")` in a Server Action for immediate read-your-own-writes,
  `revalidateTag("posts", "max")` for stale-while-revalidate, or `revalidatePath("/profile")` when there
  are no tags. Prefer tags over paths.

Bad:

```ts
export async function getPosts() {
  return db.posts.findMany();                    // queried on every request
}
```

Good:

```ts
import { cacheLife, cacheTag } from "next/cache";

export async function getPosts() {
  "use cache";
  cacheLife("hours");
  cacheTag("posts");
  return db.posts.findMany();
}
```

```ts
"use server";

import { updateTag } from "next/cache";

export async function createPost(formData: FormData) {
  const session = await requireSession();
  const title = TitleSchema.parse(formData.get("title"));
  await db.post.create({ data: { title, authorId: session.user.id } });
  updateTag("posts");
}
```

## Server Actions and data security

- `"use server"` belongs on an async function or at the top of a file of actions. Actions are POST
  endpoints reachable by direct request — validate and authorize inside every one.
- Pick one data-access approach and stay consistent: a server-only Data Access Layer (DAL) for new
  apps, or existing HTTP APIs under a zero-trust model. The DAL performs authorization and returns
  minimal DTOs; only it reads `process.env`.
- Validate input with a schema before touching the database. Check the session principal and
  ownership or tenant membership, not just the shape of an ID.
- Return only what the UI needs, never raw database rows; rate limit expensive actions (email,
  payments, bulk writes).
- Never mutate during render: cookie deletion, database writes and cache revalidation belong in
  actions or handlers, not in components.
- Closures captured by inline actions are encrypted, but do not rely on that to protect secrets; do
  not close over secrets at all.
- Same-origin checks are enforced for Server Actions; only add
  `experimental.serverActions.allowedOrigins` for proxies that need it.
- `redirect()` throws — call it after validation and outside a `try` that swallows errors. Return a
  typed result object for expected field errors and render them with `useActionState` (SKILL R13).
- Auth checks in proxy, layouts or pages do not protect an action or its data by themselves.

Bad:

```ts
"use server";

export async function updatePost(id: string, formData: FormData) {
  return db.post.update({
    where: { id },                               // ID comes from the client, no auth check
    data: { title: formData.get("title") },      // unvalidated input, raw record returned
  });
}
```

Good:

```ts
"use server";

import { updateTag } from "next/cache";

const UpdatePost = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
});

export async function updatePost(input: unknown) {
  const data = UpdatePost.parse(input);
  const session = await requireSession();
  const post = await db.post.findUnique({ where: { id: data.id }, select: { authorId: true } });
  if (!post || post.authorId !== session.user.id) return { ok: false, error: "Forbidden" as const };

  await db.post.update({ where: { id: data.id }, data: { title: data.title } });
  updateTag("posts");
  return { ok: true as const };
}
```

## Route Handlers

- Use `app/**/route.ts` with `export async function GET(request: Request)` when an endpoint must be
  callable from Client Components, webhooks or external clients. Do not call Route Handlers from
  Server Components — call the data layer directly.
- Authenticate and validate in every handler; parse and validate the JSON or form body; return proper
  status codes (401, 403, 400, 404, 409) and only the fields the caller needs.
- Use `after()` for logging and side effects that should not delay the response.

```ts
import { z } from "zod";

const Report = z.object({ from: z.string().date(), to: z.string().date() });

export async function POST(request: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = Report.safeParse(await request.json());
  if (!parsed.success) return Response.json({ error: "Invalid body" }, { status: 400 });

  const report = await buildReport(session.user.id, parsed.data);
  return Response.json({ report }, { status: 200 });
}
```

## Errors, loading and 404

- Segment `error.tsx` files are Client Components receiving `error` and `reset`; call `reset()`
  from a retry button.
- Add `app/global-error.tsx` for uncaught root errors (it renders its own `<html>` and `<body>`).
- Add `not-found.tsx` per segment or `global-not-found.tsx` for unmatched routes; call `notFound()`
  from a Server Component when a resource does not exist.
- Wrap async sections in error boundaries so one failure does not blank the page, and pair loading
  states with layout-stable skeletons.

## Navigation, metadata and assets

- Navigate with `<Link>` from `next/link`; layouts share chrome and preserve client state across
  navigation. Prefetching is on by default — opt out only for expensive or rarely used routes.
- In Client Components use `useRouter`, `usePathname` and `useSearchParams` from `next/navigation`
  (not `next/router`); wrap a component that reads `useSearchParams` in `<Suspense>` so the rest of
  the page can stay static.
- Export `metadata` or `generateMetadata` from server pages and layouts; it is not allowed in
  `"use client"` files.
- Use `next/image` for images, `next/font` for fonts and `next/script` for third-party scripts instead
  of raw `<img>`, external font requests or blocking `<script>` tags.
- Validate `searchParams` and `params` data before using it; treat them as untrusted input.

## Production checklist

- `next build` passes without prerender errors or unexpected dynamic route opt-outs.
- No request-time API outside a `<Suspense>` boundary; async work sits as deep in the tree as
  possible.
- Every Server Function and Route Handler validates input and checks authorization inside it.
- `.env*` files are gitignored; only intentionally public values use `NEXT_PUBLIC_`.
- Global error and not-found UI exists; metadata is set per route.
- Client bundle is measured: no accidental page-level `"use client"`, and large libraries are imported
  directly when their barrel files slow the build.
- Images, fonts and scripts use the framework modules; Core Web Vitals checked after deploy.

## Common mistakes

| Mistake | Fix |
|---|---|
| `"use client"` at the page or layout root | Mark only the interactive leaf. |
| Exporting `metadata` from a client file | Keep server-only exports in the server page/layout. |
| Calling a Route Handler from a Server Component | Call the data layer directly. |
| `params` / `searchParams` used without `await` | Both are Promises in page and layout props. |
| Request-time API read outside `<Suspense>` | Wrap the consuming component in Suspense, or use `"use cache: private"`. |
| Sequential `await` of independent reads | Start both promises first; use `Promise.all`. |
| `"use cache"` without a lifetime or tag | Pair with `cacheLife`; add `cacheTag` when it will be revalidated. |
| Server Action trusting the ID it receives | Validate the payload and check ownership in the action or DAL. |
| Whole database record passed to a Client Component | Map to the fields the client renders. |
| `NEXT_PUBLIC_` prefix on a secret | Prefix only public values; keep secrets server-side. |
| `next/router` imports in the App Router | Use `next/navigation`. |
| Mutating cookies or revalidating during render | Move the mutation into an action or handler. |

## Red flags

- `"use client"` on a page, layout or provider-wrapped shell; server-only exports in a client file.
- Server Actions without schema validation and an ownership or session check.
- `updateTag`/`revalidateTag`/`revalidatePath` missing after a mutation, or called during render.
- Request-time APIs outside `<Suspense>`, or every request opted into dynamic rendering by accident.
- `"use cache"` on a function with request-time reads, unpinned args, or no lifetime/tags.
- Sequential awaits at the top of a page; a page-level loading spinner replacing the shell.
- Public cache headers on per-user data; `process.env` read in a client module.
- Whole DTOs or raw ORM rows crossing to client components; unsupported serialisable types.
- Missing `error.tsx`, `not-found.tsx` or `global-error.tsx` for a user-facing route.
- Metadata, canonical URLs or OG images missing from public pages.

## Verification

- [ ] `"use client"` sits only on interactive leaves; static chrome and providers are composed from server components.
- [ ] Props crossing the boundary are minimal, serialisable and free of secrets or raw records.
- [ ] Every Server Function and Route Handler validates input and authorizes the session principal.
- [ ] Request-time APIs are inside Suspense; independent reads start together; slow sections stream behind skeletons.
- [ ] Cache directives pair with `cacheLife`; mutations call `updateTag` or `revalidateTag`; no render-time side effects.
- [ ] Hydration output is deterministic (no browser APIs or clock reads during render); `useId` for shared IDs.
- [ ] Error, loading and not-found states exist; metadata is set in server files; assets use `next/image`, `next/font`, `next/script`.
- [ ] `next build` passes and the client bundle has no accidental page-level client components.
