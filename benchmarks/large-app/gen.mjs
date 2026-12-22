import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlan, STATUS_VALUES } from './plan.mjs'
import { PRODUCT_IDS } from './pages.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const TARGETS = {
  'next-intl': { provider: 'full' },
  'next-intl-pick': { provider: 'pick' },
  'dialect-cookie': { provider: null },
  'dialect-url': { provider: null },
}

const isNative = (provider) => provider === null

const PARAM_VALUES = {
  name: "'Ada'",
  user: "'Ada'",
  store: "'Harbor Street'",
  amount: "'42'",
  date: "'2026-01-01'",
  limit: '10',
  total: '7',
  count: '3',
  type: "'physical'",
}

const TAG_RENDERERS = {
  link: '(chunks) => <a href="#">{chunks}</a>',
  b: '(chunks) => <b>{chunks}</b>',
  em: '(chunks) => <em>{chunks}</em>',
  code: '(chunks) => <code>{chunks}</code>',
}

function callFor(meta, key) {
  const m = meta
  const params = m.params.map((p) => `${p}: ${PARAM_VALUES[p]}`)
  if (m.kind === 'rich') {
    const tags = m.tags.map((tag) => `${tag}: ${TAG_RENDERERS[tag]}`)
    return `t.rich('${key}', { ${[...tags, ...params].join(', ')} })`
  }
  if (m.kind === 'plural') return `t('${key}', { count: 3 })`
  if (m.kind === 'select') return `t('${key}', { type: 'physical' })`
  return params.length ? `t('${key}', { ${params.join(', ')} })` : `t('${key}')`
}

function componentSource(c, meta, native) {
  const keyFor = (key) => (native ? `${c.group}.${key}` : key)
  const line = (key, tag = 'p') => `      <${tag}>{${callFor(meta[`${c.group}.${key}`], keyFor(key))}}</${tag}>`
  const statusPrefix = native ? `${c.group}.status` : 'status'
  const status = c.dynamicStatus
    ? `      <ul>
        {STATUSES.map((s) => (
          <li key={s}>{t(\`${statusPrefix}.\${s}\`)}</li>
        ))}
      </ul>\n`
    : ''
  const statuses = c.dynamicStatus ? `\nconst STATUSES = ${JSON.stringify(STATUS_VALUES)}\n` : ''
  const testId = c.group.replace('.', '-')

  if (c.scope === 'server') {
    const head = native
      ? `import { t } from 'next-dialect'\n${statuses}\nexport default function ${c.name}() {`
      : c.sync
      ? `import { useTranslations } from 'next-intl'\n${statuses}\nexport default function ${c.name}() {\n  const t = useTranslations('${c.group}')`
      : `import { getTranslations } from 'next-intl/server'\n${statuses}\nexport default async function ${c.name}() {\n  const t = await getTranslations('${c.group}')`
    return `${head}
  return (
    <section data-testid="${testId}">
${c.visible.map((k) => line(k)).join('\n')}
${status}    </section>
  )
}
`
  }

  const hidden = c.hidden.length
    ? `      <button type="button" data-testid="${testId}-toggle" onClick={() => setOpen((v) => !v)}>
        more
      </button>
      {open && (
        <div role="dialog">
${c.hidden.map((k) => '  ' + line(k)).join('\n')}
        </div>
      )}\n`
    : ''
  return `'use client'
${c.hidden.length ? "import { useState } from 'react'\n" : ''}${native ? "import { t } from 'next-dialect'" : "import { useTranslations } from 'next-intl'"}
${statuses}
export default function ${c.name}() {
${native ? '' : `  const t = useTranslations('${c.group}')\n`}${c.hidden.length ? '  const [open, setOpen] = useState(false)\n' : ''}  return (
    <section data-testid="${testId}">
${c.visible.map((k) => line(k)).join('\n')}
${status}${hidden}    </section>
  )
}
`
}

const imports = (list, rel) => list.map((c) => `import ${c.name} from '${rel}/components/${c.name}'`).join('\n')
const elements = (list, indent) => list.map((c) => `${indent}<${c.name} />`).join('\n')

function layoutSource(plan, provider) {
  const intl = provider !== null
  const rel = '../..'
  const head = [
    `import { LOCALES } from '../../../locales.mjs'`,
    intl ? `import { setRequestLocale${provider === 'pick' ? ', getMessages' : ''} } from 'next-intl/server'` : null,
    intl ? `import { NextIntlClientProvider } from 'next-intl'` : null,
    provider === 'pick' ? `import { PICKS, pick } from '${rel}/components/picks.js'` : null,
    imports([...plan.layout.client, ...plan.layout.server], rel),
  ].filter(Boolean)

  const client = elements(plan.layout.client, '            ')
  const server = elements(plan.layout.server, '          ')
  const body = {
    full: `        <NextIntlClientProvider>
          <header>
${client}
          </header>
          {children}
          <footer>
${server.replace(/^ {2}/gm, '    ')}
          </footer>
        </NextIntlClientProvider>`,
    pick: `        <NextIntlClientProvider messages={pick(await getMessages(), PICKS.layout)}>
          <header>
${client}
          </header>
        </NextIntlClientProvider>
        {children}
        <footer>
${server}
        </footer>`,
    none: `        <header>
${client.replace(/^ {2}/gm, '')}
        </header>
        {children}
        <footer>
${server}
        </footer>`,
  }[provider ?? 'none']

  return `${head.join('\n')}

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }))
}
export const dynamicParams = false

export default async function LocaleLayout({ children, params }) {
  const { locale } = await params
${intl ? '  setRequestLocale(locale)\n' : ''}  return (
    <html lang={locale} dir={locale === 'ar' || locale === 'he' ? 'rtl' : 'ltr'}>
      <body>
${body}
      </body>
    </html>
  )
}
`
}

function nativePageSource(plan, page) {
  const depth = 2 + (page.route ? page.route.split('/').length : 0)
  const rel = Array(depth).fill('..').join('/')
  const head = [`import { t } from 'next-dialect'`, imports([...page.server, ...page.client], rel)]
  const params = page.route.includes('[id]')
    ? `\nexport function generateStaticParams() {\n  return ${JSON.stringify(PRODUCT_IDS.map((id) => ({ id })))}\n}\nexport const dynamicParams = false\n`
    : ''
  return `${head.join('\n')}
${params}
export default function Page() {
  return (
    <main data-page="${page.name}">
      <title>{t('meta.pages.${page.titleKey}')}</title>
${elements(page.server, '      ')}
${elements(page.client, '      ')}
    </main>
  )
}
`
}

function pageSource(plan, page, provider) {
  if (isNative(provider)) return nativePageSource(plan, page)
  const depth = 2 + (page.route ? page.route.split('/').length : 0)
  const rel = Array(depth).fill('..').join('/')
  const intl = provider !== null
  const serverImports = ['getTranslations', intl ? 'setRequestLocale' : null, provider === 'pick' ? 'getMessages' : null]
  const head = [
    `import { ${serverImports.filter(Boolean).join(', ')} } from 'next-intl/server'`,
    provider === 'pick' ? `import { NextIntlClientProvider } from 'next-intl'` : null,
    provider === 'pick' ? `import { PICKS, pick } from '${rel}/components/picks.js'` : null,
    imports([...page.server, ...page.client], rel),
  ].filter(Boolean)
  const params = page.route.includes('[id]')
    ? `\nexport function generateStaticParams() {\n  return ${JSON.stringify(PRODUCT_IDS.map((id) => ({ id })))}\n}\nexport const dynamicParams = false\n`
    : ''
  const content = `${elements(page.server, '      ')}\n${elements(page.client, '      ')}`
  const body =
    provider === 'pick'
      ? `    <NextIntlClientProvider messages={pick(await getMessages(), PICKS.${page.name})}>
      <main data-page="${page.name}">
${content.replace(/^/gm, '  ')}
      </main>
    </NextIntlClientProvider>`
      : `    <main data-page="${page.name}">
${content}
    </main>`

  return `${head.join('\n')}
${params}
export async function generateMetadata({ params }) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'meta.pages' })
  return { title: t('${page.titleKey}') }
}

export default async function Page({ params }) {
  const { locale } = await params
${intl ? '  setRequestLocale(locale)\n' : ''}  return (
${body}
  )
}
`
}

function picksSource(plan) {
  const picks = { layout: plan.layout.clientPaths, ...Object.fromEntries(plan.pages.map((p) => [p.name, p.clientPaths])) }
  return `export const PICKS = ${JSON.stringify(picks, null, 2)}

export function pick(messages, paths) {
  const out = {}
  for (const keyPath of paths) {
    const parts = keyPath.split('.')
    const value = parts.reduce((node, part) => (node == null ? undefined : node[part]), messages)
    if (value === undefined) continue
    let into = out
    for (const part of parts.slice(0, -1)) into = into[part] ??= {}
    into[parts.at(-1)] = value
  }
  return out
}
`
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

export function generate() {
  const plan = buildPlan()
  const messagesDir = path.join(here, 'messages')
  fs.rmSync(messagesDir, { recursive: true, force: true })
  for (const [locale, messages] of Object.entries(plan.catalog.messages)) {
    write(path.join(messagesDir, locale, 'messages.json'), JSON.stringify(messages, null, 2) + '\n')
  }

  for (const [target, { provider }] of Object.entries(TARGETS)) {
    const root = path.join(here, target)
    fs.rmSync(path.join(root, 'app'), { recursive: true, force: true })
    fs.rmSync(path.join(root, 'components'), { recursive: true, force: true })
    for (const c of plan.components) {
      write(path.join(root, 'components', c.name + '.jsx'), componentSource(c, plan.catalog.meta, isNative(provider)))
    }
    if (provider === 'pick') write(path.join(root, 'components', 'picks.js'), picksSource(plan))
    write(path.join(root, 'app', '[locale]', 'layout.jsx'), layoutSource(plan, provider))
    for (const page of plan.pages) {
      write(path.join(root, 'app', '[locale]', ...(page.route ? page.route.split('/') : []), 'page.jsx'), pageSource(plan, page, provider))
    }
  }
  return plan
}

if (import.meta.main) {
  const plan = generate()
  console.log(
    `bench-large-app: ${Object.keys(plan.catalog.messages).length} locales, ${plan.components.length} components, ` +
      plan.pages.map((p) => `${p.name} ${p.clientPaths.length + plan.layout.clientPaths.length} client keys`).join(', ')
  )
}
