---
name: migrate-from-next-intl
description: Migrate a Next.js App Router app from next-intl to next-dialect's native API (import { t } from 'next-dialect'), so translations compile into the chunks that use them and no message catalog ships to the client. Use when asked to adopt next-dialect, replace next-intl, or remove NextIntlClientProvider / client catalogs, including large apps with hundreds of namespaced useTranslations/getTranslations call sites, t.rich/t.raw/t.has, wrapper hooks, many locales and <locale>/messages.json catalog folders.
---

# Migrate a next-intl app to next-dialect

You are moving an App Router app from next-intl to next-dialect. Target dialect's **native** API only. dialect has no next-intl compatibility layer: do not configure `intlSources`, do not import `next-dialect/intl`, and do not rely on dialect compiling `useTranslations`/`getTranslations` calls. Every call site ends up as `t(...)` imported from `next-dialect`.

Work through the phases in order. Each phase ends with a check; do not start the next phase until it passes.

## What dialect is, in one screen

```jsx
import { t } from 'next-dialect'

t('home.title')                                   // full dotted key, no namespaces
t('home.greeting', { name })                      // ICU params, same syntax as next-intl
t(`status.${s}`)                                  // one ${...} with a static prefix: bounded to status.*
t.rich('legal.terms', { link: (c) => <a href="/terms">{c}</a> })
t.dynamic(keyFromServer, params, 'errors.')       // explicit escape hatch, inlines every errors.* message
t.locale                                          // current locale string
```

- `t` is a plain function, not a hook. The same import works in server components, client components, event handlers and helpers called during render.
- The compiler binds the locale from the `[locale]` route segment by wrapping every `app/**/[locale]/**/{layout,page,template}` default export. There is no provider to mount and no `getT(locale)`.
- In production client bundles each `t(...)` call is replaced by its message. The compiler only recognises calls made **directly on the imported `t` binding** (aliasing the import is fine; passing `t` around, or calling it through a wrapper, is not compiled).
- Keys must be statically bounded in client code: a string literal, or a template literal with exactly one `${...}` and a non-empty static prefix. Anything else in a client module is a build error. `t.dynamic(expr, params, prefix)` is the opt-in escape hatch; it inlines every message under `prefix` into that chunk and logs the size.
- On the server, `t` is a runtime lookup over the precompiled catalog. Unbounded keys work there at runtime, but they fail the typecheck once types are generated.
- Catalogs are flattened to dot keys. Missing keys in a locale fall back to the default locale **at build time**; `next-dialect build` lists them per locale.
- An unknown literal key in client code is a build error (`Unknown message key "..."`). On the server an unknown key renders the key itself.

## Phase 1: Discovery

Run the scanner shipped with this skill against the app source. It needs only Node.

```bash
node <skill-dir>/scripts/scan.mjs <app-root>/src \
  --messages <app-root>/messages --pattern '{locale}/messages.json' --locale en > migration-inventory.txt
node <skill-dir>/scripts/scan.mjs <app-root>/src --messages <app-root>/messages \
  --pattern '{locale}/messages.json' --json > migration-inventory.json
```

(Use `--pattern '{locale}.json'` for flat catalogs, and point the first argument at whatever directory holds `app/`, `components/` and so on.)

The report lists, per file:

- every `useTranslations`/`getTranslations` (and `createTranslator`) with its namespace, and whether `getTranslations({ locale, namespace })` passes an explicit locale;
- every call on the resulting translator, with the method (`call`, `rich`, `raw`, `has`, `markup`), the **full** key it resolves to (namespace joined), and a key kind:
  - `literal`, `conditional` (`a ? 'x' : 'y'`), `template` (bounded by prefix): mechanical rewrites;
  - `template-multi` (two or more `${}`), `unbounded` (variable, call, concatenation, dynamic namespace): need restructuring;
- `passed-around`: the translator escapes as a value (`label={t}`, `fn(t)`), which dialect cannot compile;
- wrapper hooks: local functions that wrap `useTranslations`/`getTranslations`, and modules that re-export them (`export { useTranslations } from 'next-intl'`). Calls through those wrappers are traced across files;
- the rest of the next-intl surface: `NextIntlClientProvider`, `getMessages`/`useMessages`, `useLocale`/`getLocale`, `useFormatter`/`getFormatter`, `useNow`, `useTimeZone`, `setRequestLocale`, `getRequestConfig`, `createNavigation`, `defineRouting`, `hasLocale`, `createMiddleware`, `createNextIntlPlugin`;
- with `--messages`, a catalog check: `unknown-key`, `no-matches` (template matches nothing), `raw-object` (`t.raw` on an object/array), `has-true`/`has-false`.

The scanner is regex-based. After running it, also grep for what it can miss and add the hits to the inventory by hand:

```bash
grep -rnE "next-intl|NextIntl|useTranslations|getTranslations" --include='*.{ts,tsx,js,jsx,mjs}' <app-root> | grep -v node_modules
grep -rnE "routing\.|from ['\"].*i18n/(routing|navigation|request)" --include='*.{ts,tsx,js,jsx}' <app-root>/src
ls <app-root>/{middleware,proxy}.{ts,js} <app-root>/src/{middleware,proxy}.{ts,js} 2>/dev/null
```

Write down, before changing anything:

1. Locales, default locale, catalog folder and file layout (`<dir>/<locale>/messages.json` or `<dir>/<locale>.json`), and whether non-default catalogs are complete.
2. The `[locale]` segment name and where it sits (`app/[locale]/...`, or under route groups). dialect binds the locale only for entries below that segment.
3. The middleware/proxy: what it does besides locale routing (auth, rewrites, headers, caching), its matcher, `localePrefix`, `localeDetection`, `localeCookie`, `pathnames`, `domains`.
4. Every importer of `routing` / `createNavigation` exports (`Link`, `redirect`, `usePathname`, `useRouter`, `getPathname`).
5. Where `NextIntlClientProvider` is mounted and what `messages` it receives (all of `getMessages()`, or a `pick(...)` of namespaces).
6. Counts from the summary block: calls, `restructure` count, wrappers. The restructure list is the real work; the rest is mechanical.

Check: the inventory accounts for every grep hit.

## Phase 2: Configuration

### Install and wrap next.config

```bash
npm install next-dialect
```

Before:

```js
// next.config.mjs
import createNextIntlPlugin from 'next-intl/plugin'
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')
export default withNextIntl({ /* app config */ })
```

After (end state):

```js
// next.config.mjs
import { withDialect } from 'next-dialect/config'

export default withDialect(
  { /* app config, unchanged */ },
  {
    locales: ['en', 'de', 'fr' /* every locale */],
    defaultLocale: 'en',
    messages: './messages',
    messagesPattern: '{locale}/messages.json',
    localeSource: 'url',
    localePrefix: 'always',
  }
)
```

Options (from `next-dialect/config`):

| option | meaning |
| --- | --- |
| `locales` (required) | every locale; must match the catalog folders |
| `defaultLocale` | fallback source for missing keys and the types catalog; defaults to `locales[0]` |
| `messages` | catalog directory, default `./messages` |
| `messagesPattern` | path of one catalog inside `messages`; `{locale}` is required and must be in the first path segment. `'{locale}.json'` (default) or `'{locale}/messages.json'` for Crowdin-style folders |
| `localeSource` | `'cookie'` (default) or `'url'`, see below |
| `localePrefix` | `'always'` or `'as-needed'` (cookie-mode proxy routing) |
| `localeParam` | name of the route segment, default `'locale'` |
| `compiler` | `'loader'` (default; keeps SWC, wires both webpack and Turbopack) or `'babel'` |
| `detection` | `{ cookie: 'DIALECT_LOCALE', acceptLanguage: true }` for cookie mode |
| `types` | `{ output }` or `false`, see Phase 5 |

Turbopack needs nothing extra: with the default `compiler: 'loader'`, `withDialect` adds `turbopack.rules` for `*.{js,jsx,mjs,ts,tsx,mts}` (app source only, not `node_modules`) and merges with rules you already have under that glob. It also adds a webpack `enforce: 'pre'` rule and calls your own `webpack` function afterwards. If you need the rules yourself (for a hand-built `turbopack` object), `turbopackRules()` and `TURBOPACK_GLOB` are exported from `next-dialect/config`. Keep `turbopack.root` if the app is in a monorepo.

`withDialect` must be the **outermost** wrapper: the `next-dialect` CLI reads its settings from a non-enumerable property on the exported object, and plugins that spread the config (`createNextIntlPlugin`, bundle analyzers, Sentry, ...) drop it, so `next-dialect build` fails with `next.config must use withDialect(...)`. Write `withDialect(withOtherPlugins(nextConfig), options)`. Only `next.config.mjs` and `next.config.js` are read by the CLI.

### Choose `localeSource`

- **`'url'`** (recommended when the app already has a proxy/middleware, a CDN, or caches keyed by URL): the locale comes from the first path segment. Client chunks are built locale-neutral and each localized chunk gets a small per-locale table script. HTML and chunks are cacheable by URL, nothing varies on cookies, and Next's own compression stays on. Requires the post-build step and composes with an existing proxy.
- **`'cookie'`**: `createDialectProxy()` from `next-dialect/proxy` serves localized chunks per request by cookie (`Vary: Cookie`) and does locale redirects itself. Simple for an app with no proxy of its own, worse for shared caches.

### URL mode: compose with the existing proxy

`createUrlLocaleProxy` (from `next-dialect/url-proxy`) does not route. It takes the request and the upstream response from your proxy and stamps the locale (it reads a rewrite target if your proxy rewrote). Keep your locale routing (redirect `/` to `/<locale>`, detection) where it is and pass its response through.

Before:

```ts
// src/proxy.ts (Next 16) or src/middleware.ts
import createMiddleware from 'next-intl/middleware'
import { routing } from './i18n/routing'

const intl = createMiddleware(routing)

export default function proxy(request: NextRequest) {
  const auth = checkAuth(request)
  if (auth) return auth
  return intl(request)
}

export const config = { matcher: ['/((?!api|_next|.*\\..*).*)'] }
```

After:

```ts
import createMiddleware from 'next-intl/middleware'
import { createUrlLocaleProxy } from 'next-dialect/url-proxy'
import { routing } from './i18n/routing'

const intl = createMiddleware({ ...routing, localeCookie: false, alternateLinks: false })
const dialect = createUrlLocaleProxy({ locales: routing.locales })

export function proxy(request: NextRequest) {
  const auth = checkAuth(request)
  if (auth) return auth
  return dialect(request, intl(request))
}

export const config = { matcher: ['/((?!api|_next|.*\\..*).*)'] }
```

Notes:

- `dialect(request, upstream)` accepts a `Response` or a `Promise<Response>` and returns the same kind. Redirect responses pass through untouched.
- Passing `{ locales }` is optional when next.config is evaluated in the proxy runtime (it publishes `DIALECT_LOCALES`); pass it anyway on platforms that evaluate next.config only at build time.
- The matcher may keep excluding `_next`: in url mode chunks need no proxy.
- `next-intl/middleware` is routing-only here (no messages, no provider) and may stay as the router. To drop the `next-intl` dependency entirely, replace it with your own redirect: if the first path segment is not a locale, negotiate one (cookie, then `Accept-Language`, then default) and `NextResponse.redirect` to `/<locale><path>`; then `return dialect(request, response)`.

Change the build script to run the post-build step, and keep `next start`:

```json
{
  "scripts": {
    "build": "next-dialect build",
    "start": "next start"
  }
}
```

`next-dialect build` runs `next build` (extra arguments pass through, e.g. `next-dialect build --webpack`), reports missing keys per locale, then neutralizes localized chunks and emits the per-locale tables (`next-dialect: N chunk(s) made locale-neutral, M per-chunk table(s)...`). A plain `next build` in url mode leaves message tokens in the chunks: never deploy that. CI/deploy pipelines that call `next build` directly must call `next-dialect build` instead.

### Cookie mode instead

```ts
// proxy.ts
import { createDialectProxy } from 'next-dialect/proxy'

export const proxy = createDialectProxy()

export const config = { matcher: '/((?!_next/image|favicon.ico).*)' }
```

The matcher must include `/_next/static/` (the proxy serves localized chunks). To combine with your own logic, call `createDialectProxy()` once and route `/_next/static/` requests to it before anything else. Build with `next-dialect build`; serve with `next start` behind this proxy.

### Static export

With `output: 'export'`, `next-dialect build` forks `out/` into one complete static site per locale under `dist/`. No proxy is involved.

Check: `next-dialect build` succeeds with the config in place and next-intl still wired (see Phase 7 for running both).

## Phase 3: Rewrite call sites

Do this in batches (by route or by directory), building after each batch. The scanner's per-call output is the worklist.

### 3.1 Namespaces become full keys

dialect has no namespaces. Join the namespace into every key; the key inside the catalog does not change.

Before:

```tsx
'use client'
import { useTranslations } from 'next-intl'

export function Header({ count }: { count: number }) {
  const t = useTranslations('header.nav')
  return (
    <nav>
      <a href="/">{t('home')}</a>
      <span>{t('inbox', { count })}</span>
    </nav>
  )
}
```

After:

```tsx
'use client'
import { t } from 'next-dialect'

export function Header({ count }: { count: number }) {
  return (
    <nav>
      <a href="/">{t('header.nav.home')}</a>
      <span>{t('header.nav.inbox', { count })}</span>
    </nav>
  )
}
```

Server components: `const t = await getTranslations('ns')` disappears the same way; the component no longer needs to be `async` for translations.

```tsx
// before
import { getTranslations } from 'next-intl/server'
export default async function Page() {
  const t = await getTranslations('settings')
  return <h1>{t('title')}</h1>
}

// after
import { t } from 'next-dialect'
export default function Page() {
  return <h1>{t('settings.title')}</h1>
}
```

Rules while rewriting:

- Remove the `const t = useTranslations(...)` line and import `t` from `next-dialect`. If the file still has a local `t` (several translators, or a variable named `t`), rename the local, never shadow the import.
- Several translators in one component (`const tCommon = useTranslations('common')`): all become `t('common.…')`.
- No-namespace `useTranslations()` calls already use full keys: only the import changes.
- Do not reintroduce namespaces with a helper like `const tt = (k) => t('header.' + k)`: concatenation is unbounded and fails the client build. A helper using a template, ``(k: string) => t(`header.${k}`)``, does compile, but inlines **every** `header.*` message into that chunk. Use it only as a stopgap on small namespaces.
- `t` is a function, not a hook: you may now call it in event handlers, callbacks and plain helpers called from components. Do not call it at module top level (no locale is bound there on the server).

### 3.2 Wrapper hooks

For each wrapper in the inventory (`useT(ns)`, `useCommonTranslations()`, a re-export module): rewrite its callers to import `t` from `next-dialect` directly with full keys, then delete the wrapper. Do not keep a wrapper that returns `t`: calls through it are not compiled in client code. If the wrapper added behaviour (default params, fallback text, logging), inline that at the call sites or move it into a helper that takes the already-translated string.

### 3.3 Parameters and ICU

Message syntax is the same ICU MessageFormat: `{name}`, `plural` (with `offset:` and `=N`), `selectordinal`, `select`, `number`/`date`/`time` with styles or `::skeletons`, and `<tag>` rich text. Messages and params need no change, except:

- **Named formats from next-intl's `formats` config** (`{price, number, currency}` resolved through `getRequestConfig({ formats })`) are not supported. Rewrite those messages to ICU skeletons in every locale: `{price, number, ::currency/EUR}`, `{d, date, ::yyyyMMMd}`. Built-in styles `percent`, `integer`, and `short|medium|long|full` for date/time work as-is.
- **Time zone**: dialect formats dates with the runtime's time zone (server's during SSR, browser's on the client). If the app set `timeZone` in `getRequestConfig`/`NextIntlClientProvider`, format such dates before passing them in (e.g. `new Intl.DateTimeFormat(t.locale, { timeZone, dateStyle: 'medium' }).format(d)`) and pass the string as a plain `{param}`.
- Date params accept `Date` or a timestamp number.

### 3.4 Rich text

`t.rich` keeps the same shape: tag callbacks receive the children and return React nodes; plain params may be strings, numbers or React nodes.

```tsx
// before
const t = useTranslations('legal')
t.rich('terms', { link: (chunks) => <Link href="/terms">{chunks}</Link>, name })

// after
t.rich('legal.terms', { link: (chunks) => <Link href="/terms">{chunks}</Link>, name })
```

A tag with no callback renders its children unwrapped. `t.markup` (HTML string output) has no equivalent: switch the call site to `t.rich` with React callbacks. Where a string is truly required (an email body built on the server), render the `t.rich` result with `renderToStaticMarkup` from `react-dom/server` in that server-only module.

### 3.5 `t.raw`

There is no `t.raw`. Pick by what the raw value is:

- **A string rendered as-is** (no ICU parsing wanted, e.g. contains `{` literally, or HTML handed to `dangerouslySetInnerHTML`): use `t('key')`. If the text contains ICU syntax characters that must stay literal, escape them in the catalogs with ICU quoting (`'{'`), or make it a rich message with tags and use `t.rich`.
- **An array or object** (lists of FAQ items, feature bullets, select options): catalogs are flattened, so `faq.items.0.question`, `faq.items.1.question`, ... are ordinary keys. Iterate over a code-side list of ids and translate each leaf:

```tsx
// before
const items = t.raw('faq.items') as { q: string; a: string }[]
return items.map((item, i) => <Item key={i} q={item.q} a={item.a} />)

// after
const FAQ = ['0', '1', '2', '3'] as const
return FAQ.map((i) => <Item key={i} q={t(`faq.items.${i}.q`)} a={t(`faq.items.${i}.a`)} />)
```

  Each template is bounded by its prefix (`faq.items.`), and its suffix (`.q`) narrows it further. If translators may change the number of items per locale, restructure the catalog to fixed ids (`faq.items.shipping.q`) and keep the id list in code; that also makes the list reviewable.
- **A raw value used as data** (URLs, config): move it out of the catalogs into code.

### 3.6 `t.has`

There is no `t.has`. A key's existence is known at build time, so decide it there:

- If the key exists in the default catalog, `has` is always true in every locale (missing locales fall back to the default at build time). Replace `t.has('x') ? t('x') : fallback` with `t('x')`.
- If the key is genuinely optional (present for some entities only), make the optionality data: keep an explicit list of ids that have the message, generated from the default catalog if needed, and check membership in code:

```tsx
// before
{t.has(`plans.${id}.badge`) && <Badge>{t(`plans.${id}.badge`)}</Badge>}

// after
const PLANS_WITH_BADGE = new Set(['pro', 'team'])
{PLANS_WITH_BADGE.has(id) && <Badge>{t(`plans.${id}.badge`)}</Badge>}
```

- Never emulate `has` with `t(key) === key`: on the client an unknown literal key is a build error, and a template key that matches nothing is too.

### 3.7 Dynamic keys

Classify each non-literal key from the inventory:

| inventory kind | client component | server component |
| --- | --- | --- |
| `template` (one `${}`, static prefix after joining the namespace) | compiles, bounded to matching keys | works |
| `conditional` (`ok ? 'a' : 'b'`) | split into `ok ? t('ns.a') : t('ns.b')` | same |
| `template-multi` | restructure | restructure for types |
| `unbounded` | build error: restructure | works at runtime, fails typecheck with generated types |

Namespace joining often bounds a key for free: in next-intl, ``useTranslations('status')`` + ``t(`${s}`)`` had no prefix; in dialect ``t(`status.${s}`)`` is bounded to `status.*`.

Restructuring options, best first:

1. **Literal union + template**: narrow the variable's type and keep one template call.

   ```tsx
   type Status = 'active' | 'pending' | 'closed'
   t(`orders.status.${status satisfies Status}`)
   ```

2. **Literal map** when keys don't share a prefix or the value comes from outside:

   ```tsx
   const LABEL = {
     timeout: () => t('errors.network.timeout'),
     denied: () => t('auth.denied'),
   } satisfies Record<ErrorCode, () => string>
   return LABEL[code]()
   ```

   Keep the `t(...)` calls inside functions so they run during render, not at module load.

3. **Two-level keys** (`` `${a}.${b}` ``): flatten to one variable (`` `plans.${a}_${b}` `` after renaming catalog keys), or nest literal maps.

4. **Keys that arrive as data** (from an API, CMS, error payloads): `t.dynamic(key, params, 'errors.')` with the tightest prefix possible. The compiler warns with the inlined size; anything above a few KB is a sign to restructure into a literal map, or to translate on the server and send the string.

5. **Translator passed as a value** (`passed-around`): pass translated strings or a literal map instead, or import `t` in the child component.

### 3.8 Other next-intl APIs

| next-intl | dialect |
| --- | --- |
| `useLocale()`, `await getLocale()` | `t.locale` |
| `useMessages()`, `getMessages()` | none; remove (they exist to feed the provider) |
| `setRequestLocale(locale)` | remove; the compiler binds the locale for `[locale]` layouts/pages/templates |
| `hasLocale(routing.locales, l)` + `notFound()` in the layout | keep an app-owned `locales` array and `generateStaticParams`/`dynamicParams = false`; an unknown `[locale]` makes dialect throw `Unknown locale` |
| `useFormatter()` / `getFormatter()` | none; use `Intl.NumberFormat`/`Intl.DateTimeFormat`/`Intl.RelativeTimeFormat` with `t.locale`, or move the formatting into the message (`{n, number, ::compact-short}`) |
| `useNow()`, `useTimeZone()` | none; read from your own context/props |
| `createNavigation(routing)` (`Link`, `redirect`, `useRouter`, `usePathname`, `getPathname`) | none; write small app helpers that prefix `t.locale` (below) |
| `routing.pathnames` (localized pathnames) | none; keep them as rewrites in your proxy |

Locale-aware navigation helpers to replace `createNavigation`:

```tsx
// src/i18n/navigation.tsx
'use client'
import NextLink from 'next/link'
import { useRouter as useNextRouter, usePathname as useNextPathname } from 'next/navigation'
import { t } from 'next-dialect'
import type { ComponentProps } from 'react'

export const localize = (href: string, locale = t.locale) => `/${locale}${href === '/' ? '' : href}`

export function Link({ href, locale, ...props }: Omit<ComponentProps<typeof NextLink>, 'href'> & { href: string; locale?: string }) {
  return <NextLink href={localize(href, locale)} {...props} />
}

export function usePathname() {
  return useNextPathname().replace(/^\/[^/]+/, '') || '/'
}

export function useRouter() {
  const router = useNextRouter()
  return { ...router, push: (href: string) => router.push(localize(href)), replace: (href: string) => router.replace(localize(href)) }
}
```

For server-side `redirect`, use `redirect(localize(path))` from `next/navigation` with a server copy of `localize` (same function, without `'use client'`). Switching locale is a plain link to `localize(usePathname(), other)`; in url mode the next document loads the other locale's tables.

### 3.9 Outside the `[locale]` layout/page tree

The compiler binds the locale when a `[locale]` layout, page or template renders. Verified behaviour (Next 16, Turbopack and webpack):

- `generateMetadata` in a `[locale]` page or layout: **works** with plain `t`, for static (SSG) and `force-dynamic` pages, in every locale. Drop the `{ locale }` argument:

  ```tsx
  // before
  export async function generateMetadata({ params }) {
    const { locale } = await params
    const t = await getTranslations({ locale, namespace: 'settings' })
    return { title: t('metaTitle') }
  }

  // after
  export async function generateMetadata() {
    return { title: t('settings.metaTitle') }
  }
  ```

- Server functions called while a `[locale]` page renders: **work**.
- Route handlers (`app/[locale]/**/route.ts`), even under the segment: **throw** `t used before a locale was bound`. The same applies to anything that runs without a `[locale]` layout/page render: server actions invoked from the client (verify in the app), `opengraph-image`/`icon`, `sitemap`, `robots`, and code outside `app/**/[locale]/`.

dialect has no public way to bind a locale by hand (`next-dialect/internal` is not public API: do not import it). For each case in the inventory:

1. **Server action returning user-facing text**: return a status/key union instead and translate in the component that renders it (``t(`checkout.errors.${result.code}`)``), or return data and let the page re-render.
2. **Route handler / OG image / sitemap needing text**: move the text into a page or server component if possible. Otherwise this is an API gap: keep that one handler on next-intl's `createTranslator({ locale, messages, namespace })` (from `next-intl`, loading the catalog JSON yourself) and record it in the migration notes, so `next-intl` stays a dependency only for it.
3. Static strings in such handlers that never needed ICU can be read from the default catalog JSON directly; do not add a second lookup mechanism for anything that renders in pages.

Check after each batch: `next-dialect build` passes on Turbopack (the Next 16 default) with no `Unknown message key` or `needs a statically bounded key` errors, and the migrated routes render the same text as before in two locales.

## Phase 4: Remove next-intl

Only after the scanner reports zero translator calls (`"calls": 0`).

1. Layouts: remove `NextIntlClientProvider`, `getMessages`, `setRequestLocale`, and any `pick(messages, ...)` helper.

   ```tsx
   // before
   export default async function LocaleLayout({ children, params }) {
     const { locale } = await params
     if (!hasLocale(routing.locales, locale)) notFound()
     setRequestLocale(locale)
     const messages = await getMessages()
     return (
       <html lang={locale}>
         <body>
           <NextIntlClientProvider messages={pick(messages, ['common', 'header'])}>{children}</NextIntlClientProvider>
         </body>
       </html>
     )
   }

   // after
   export function generateStaticParams() {
     return LOCALES.map((locale) => ({ locale }))
   }
   export const dynamicParams = false

   export default async function LocaleLayout({ children, params }) {
     const { locale } = await params
     return (
       <html lang={locale}>
         <body>{children}</body>
       </html>
     )
   }
   ```

   Keep `generateStaticParams` / `dynamicParams` as they were if the app relied on dynamic locales; just make sure an unsupported locale 404s in the proxy before rendering.
2. Delete `src/i18n/request.ts` (`getRequestConfig`) and remove `createNextIntlPlugin` from next.config.
3. Delete `src/i18n/navigation.ts`'s `createNavigation`, replaced by the helpers from 3.8. Keep `routing.ts` only if the proxy still uses `next-intl/middleware`; otherwise replace it with a plain `export const LOCALES = [...] as const`.
4. Remove `next-intl` type augmentation (`declare module 'next-intl' { interface AppConfig ... }`, `global.d.ts` with `IntlMessages`).
5. `npm uninstall next-intl` unless the proxy still uses `next-intl/middleware` for routing.

Check: `grep -rn "next-intl" src` returns only the proxy (or nothing), and the build passes.

## Phase 5: Types

`withDialect` writes `dialect-messages.d.ts` in the project root whenever next.config loads (and regenerates it on catalog changes in `next dev`). To generate it explicitly, e.g. in CI before `tsc`:

```bash
npx next-dialect types
```

It is generated from the default-locale catalog and augments `next-dialect`:

```ts
declare module 'next-dialect' {
  interface DialectMessages {
    'home.greeting': { params: { name: string | number }; tags: never }
    'legal.terms': { params: { name: string | number }; tags: 'link' | 'em' }
  }
  interface DialectNamespaces { 'home': true; 'legal': true }
}
```

With it, `t('home.greetng')` is a type error, missing or wrong params are type errors, keys with tags must use `t.rich` and require one callback per tag, `select` params are typed as their literal options (plus any string when the select has an `other` branch), and template keys are checked against the catalog (`` t(`status.${s}`) `` needs `s` to produce a known key).

Steps:

1. Make sure `tsconfig.json` includes it: add `"dialect-messages.d.ts"` to `include` if `include` doesn't already cover the project root.
2. Decide whether to commit it. Committing keeps `tsc` working without loading next.config; otherwise run `next-dialect types` before `tsc` in CI.
3. Change the output path with `types: { output: 'src/types/dialect-messages.d.ts' }`; disable with `types: false`.
4. Run `tsc --noEmit`. Fix every error: they are real (unknown keys, wrong params, `unbounded` server keys typed as `string`).
   - For a server-side key that is truly dynamic, narrow it to a union of known keys, or use `t.dynamic(key)` which accepts `string`.

Check: `tsc --noEmit` passes.

## Phase 6: Verification

1. **Both bundlers.** Next 16 builds with Turbopack by default.

   ```bash
   npx next-dialect build            # Turbopack
   npx next-dialect build --webpack  # webpack
   ```

   Both must pass, and both must report the same missing-key list.
2. **Runtime smoke test** on `next start`, for at least the default locale, one RTL locale if any, and one locale with incomplete catalogs: visit every migrated route, interact with client components that translate in handlers, and check for raw keys in the page (`grep -E '\b[a-z]+(\.[a-zA-Z0-9_]+){2,}\b'` on the HTML is a cheap heuristic) and for hydration warnings in the console.
3. **No catalog ships to the client.** For each representative page, before and after the migration:

   ```bash
   node <skill-dir>/scripts/measure.mjs --messages ./messages --pattern '{locale}/messages.json' \
     --locale en --out before-en.json http://localhost:3000/en http://localhost:3000/en/settings
   ```

   It fetches the HTML and every script it references, then reports how many catalog messages (12+ characters) appear in the HTML and in the scripts, their bytes, the raw and gzip size of the scripts, `nextIntlProviderPayload` (a provider/messages payload in the HTML), and `catalogShare` (fraction of all catalog messages found on the page). For cookie mode add `--cookie DIALECT_LOCALE=<locale>`. Run it for 2-3 locales (`--locale de` with a `/de/...` URL).

   Pass criteria after migration:
   - `nextIntlProviderPayload` is `false`;
   - `scripts.messages` counts only messages the page's client components can render (bounded templates and `t.dynamic` add their whole prefix: check those are expected);
   - `catalogShare` drops to roughly what the page displays;
   - `scripts.gzip` is lower than before by about the old provider payload.

   Detection is by message text, so it sees plain and `{param}` messages; dialect ships plural/select/tag messages as precompiled ASTs, which are not counted in `scripts.messages`; judge those by `scripts.gzip`. A next-intl provider payload also appears on pages that render none of its messages (it is mounted in the layout), which is exactly the cost being removed.

   Messages in lazily loaded chunks (`next/dynamic`, route prefetch) are not in the initial HTML; measure those pages directly.
4. **Per-page translation bytes.** Put the before/after JSON side by side and report per page and locale: `html.messageBytes + scripts.messageBytes`, `scripts.gzip`, and `catalogShare`. A regression in one page usually means a `t.dynamic` without a prefix, or a broad template prefix in a shared component.
5. **URL mode only:** the build log line `N chunk(s) made locale-neutral, M per-chunk table(s)` must show N > 0; responses for `/<locale>/...` carry `content-language: <locale>`; the same chunk URL is served for every locale.
6. Run the app's existing test suites.

## Phase 7: Incremental migration (route by route)

dialect and next-intl can run in one app while you migrate, because dialect only compiles `t` imported from `next-dialect` and only wraps `[locale]` entries; next-intl's provider and hooks keep working beside it. This was verified on Next 16 with next-intl 4.8, on both Turbopack and webpack, in url mode: one `[locale]` page rendering `getTranslations` and native `t` on the server plus a `useTranslations` client component and a native-`t` client component, all correct in two locales, with `next-intl/middleware` composed through `createUrlLocaleProxy`.

The coexistence setup:

```js
// next.config.mjs
import createNextIntlPlugin from 'next-intl/plugin'
import { withDialect } from 'next-dialect/config'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

export default withDialect(withNextIntl(nextConfig), {
  locales: LOCALES,
  defaultLocale: 'en',
  messages: './messages',
  messagesPattern: '{locale}/messages.json',
  localeSource: 'url',
})
```

```tsx
// app/[locale]/layout.tsx during the migration: unchanged next-intl wiring, narrowed provider
export default async function LocaleLayout({ children, params }) {
  const { locale } = await params
  setRequestLocale(locale)
  const messages = await getMessages()
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider messages={pick(messages, STILL_ON_NEXT_INTL)}>{children}</NextIntlClientProvider>
      </body>
    </html>
  )
}
```

Both libraries read the same catalogs; `getRequestConfig` keeps loading `<locale>/messages.json` for next-intl. Order of work:

1. Phase 2 config with **both** plugins, dialect outermost: `withDialect(withNextIntl(nextConfig), options)`. Keep `src/i18n/request.ts`, the provider, and next-intl routing. In url mode compose the proxy as in Phase 2; in this state `next-intl/middleware` remains the router.
2. Migrate leaf client components first (they are where the client catalog cost is). Then the server components of the same routes.
3. After each batch, shrink the provider: pass only the namespaces still used by unmigrated client components. The scanner's JSON (`files[].isClient`, `calls[].namespace`) gives the remaining client namespaces:

   ```bash
   node -e "const r=require('./migration-inventory.json');console.log([...new Set(r.files.filter(f=>f.isClient).flatMap(f=>f.calls.map(c=>c.namespace.split('.')[0])))].sort().join('\n'))"
   ```

   ```tsx
   <NextIntlClientProvider messages={pick(messages, STILL_ON_NEXT_INTL)}>{children}</NextIntlClientProvider>
   ```

   The client payload shrinks with every batch; measure with Phase 6 step 3.
4. Do not convert half a component: one component uses one library. Shared components used by migrated and unmigrated routes are migrated once, everywhere.
5. When the client namespace list is empty, remove the provider (Phase 4 step 1); when the scanner reports zero calls, finish Phase 4.

During coexistence the catalogs are shared: do not rename or move keys until both sides have stopped using them, and run both `tsc` and the build after each batch.
