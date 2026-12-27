// Hydrated-UX tests for next-static-intl, run against BOTH serving flows.
// Every test also fails on any browser console error — which catches
// hydration mismatches between server-rendered strings and the inlined
// messages the browser loads for the locale.
import { test, expect } from '@playwright/test'
import { hydrated } from '../../../shared/hydrated.mjs'
import { trackNetwork } from '../../../shared/network.mjs'
import { runtimePartsIn } from '../../../shared/client-runtime.mjs'

const TARGETS = [
  { name: 'static', base: `http://localhost:${process.env.E2E_STATIC_PORT}` },
  { name: 'ssr', base: `http://localhost:${process.env.E2E_SSR_PORT}` },
]

function trackConsole(page) {
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

async function expectDutchHome(page) {
  await expect(page.locator('h1')).toHaveText('Lever elke taal als zijn eigen bundel')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
}

for (const { name, base } of TARGETS) {
  test.describe(`${name} flow`, () => {
    test('nl: hydrates, cycles status, compile-time fallback appears', { tag: '@cross-browser' }, async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      await expectDutchHome(page)
      await expect(page.getByTestId('status-template')).toHaveText('Actief')
      await expect(page.getByTestId('status-dynamic')).toHaveText('Actief')
      await page.getByRole('button', { name: 'Wissel status' }).click()
      // status.pending is missing from nl/messages.json — the en string is baked in.
      await expect(page.getByTestId('status-template')).toHaveText('Pending')
      await expect(page.getByTestId('status-dynamic')).toHaveText('Pending')
      await page.getByRole('button', { name: 'Wissel status' }).click()
      await expect(page.getByTestId('status-template')).toHaveText('Gesloten')
      await expect(page.getByTestId('status-dynamic')).toHaveText('Gesloten')
      expect(errors).toEqual([])
    })

    for (const [locale, quoted, rich, opens] of [
      ['en', "It's Ada's {turn}", "It's Ada's turn", /^Opens January 1, 2026 at 1:00\sAM$/],
      ['nl', "Nu is 't Ada's {beurt}", "Nu is 't Ada's beurt", /^Opent op 1 januari 2026 om 01:00$/],
    ]) {
      test(`${locale}: a browser and a server in different time zones hydrate the same dates and quoting`, async ({ browser }) => {
        const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' })
        const page = await context.newPage()
        const errors = trackConsole(page)
        for (const path of name === 'ssr' ? ['/', '/dynamic'] : ['/']) {
          await page.goto(`${base}/${locale}${path}`)
          expect(await page.evaluate(() => new Date(1767225600000).getDate())).toBe(31)
          await (await hydrated(page.getByTestId('cart-add'))).click()
          await expect(page.getByTestId('cart')).toHaveText(locale === 'nl' ? '1 artikel in je winkelwagen' : '1 item in your cart')
          await expect(page.getByTestId('quoted')).toHaveText(quoted)
          await expect(page.getByTestId('quoted-rich')).toHaveText(rich)
          await expect(page.getByTestId('opens')).toHaveText(opens)
        }
        expect(errors).toEqual([])
        await context.close()
      })
    }

    test('en: interpolation reacts to typing', async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/en/')
      await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
      await page.getByLabel('name').fill('Grace')
      await expect(page.getByTestId('greeting')).toHaveText('Hello, Grace!')
      expect(errors).toEqual([])
    })

    test('nl: lazy panel loads its own strings in the locale', { tag: '@cross-browser' }, async ({
      page,
    }) => {
      const errors = trackConsole(page)
      // Capture the bodies of scripts fetched after the click. The static flow
      // loads the chunk's Dutch table; the SSR flow resolves the chunk's locale
      // from the cookie. Either way the delivered JavaScript must contain
      // Dutch constants.
      const network = trackNetwork(page)
      await page.goto(base + '/nl/')
      const toggle = await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))
      const scripts = []
      page.on('response', (r) => new URL(r.url()).pathname.endsWith('.js') && scripts.push(r.text().catch(() => '')))
      await toggle.click()
      const panel = page.getByTestId('lazy-panel')
      await expect(panel.locator('strong')).toHaveText('Lazy geladen')
      await expect(panel.locator('p')).toHaveText(
        'De strings van dit paneel leven alleen in zijn eigen lazy chunk.'
      )
      await network.untilQuietAfterLoad()
      const lazyBodies = await Promise.all(scripts)
      expect(lazyBodies.some((b) => b.includes('Lazy geladen'))).toBe(true)
      expect(lazyBodies.some((b) => b.includes('Lazily loaded'))).toBe(false)
      expect(errors).toEqual([])
    })

    for (const [locale, texts] of [
      ['en', ['Your cart is empty', '1 item in your cart', '2 items in your cart']],
      ['nl', ['Je winkelwagen is leeg', '1 artikel in je winkelwagen', '2 artikelen in je winkelwagen']],
    ]) {
      test(`${locale}: ICU plural follows ${locale} plural rules`, async ({ page }) => {
        const errors = trackConsole(page)
        await page.goto(`${base}/${locale}/`)
        await expect(page.getByTestId('cart')).toHaveText(texts[0])
        await page.getByTestId('cart-add').click()
        await expect(page.getByTestId('cart')).toHaveText(texts[1])
        await page.getByTestId('cart-add').click()
        await expect(page.getByTestId('cart')).toHaveText(texts[2])
        await page.getByTestId('cart-clear').click()
        await expect(page.getByTestId('cart')).toHaveText(texts[0])
        expect(errors).toEqual([])
      })
    }

    test('nl: ICU select and number/date formatting', async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      await expect(page.getByTestId('plan')).toHaveText('Je hebt het gratis abonnement')
      await page.getByTestId('plan-next').click()
      await expect(page.getByTestId('plan')).toHaveText('Je hebt het Pro-abonnement')
      // 25% + a medium date, formatted by the browser's own Intl for nl.
      await expect(page.getByTestId('discount')).toHaveText('25% korting tot 1 jun 2026')
      expect(errors).toEqual([])
    })

    test('en: complex ICU — multi-var, offset plural, nested #/args, ordinal, hostile chars', async ({
      page,
    }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/en/')
      await expect(page.getByTestId('multi')).toHaveText('Ann, Ben and Chi met at Delft')
      // count = 0: exact =0 branches
      await expect(page.getByTestId('party')).toHaveText('Nobody is coming')
      await expect(page.getByTestId('ordinal')).toHaveText('0th place')
      await expect(page.getByTestId('inbox')).toHaveText('Ada has no messages')
      // hostile characters survive minified-JS inlining + HTML escaping + hydration
      await expect(page.getByTestId('escapes')).toHaveText(
        'He said: "don\'t `break` \\ <this> & that" — 100% $done'
      )
      // count = 1: exact =1 + nested args
      await page.getByTestId('cart-add').click()
      await expect(page.getByTestId('party')).toHaveText('Only Ada is there')
      await expect(page.getByTestId('ordinal')).toHaveText('1st place')
      await expect(page.getByTestId('inbox')).toHaveText('Ada has 1 message from Bob')
      // count = 2: offset:1 -> 'one' branch; ordinal 'two'
      await page.getByTestId('cart-add').click()
      await expect(page.getByTestId('party')).toHaveText('Ada and one guest')
      await expect(page.getByTestId('ordinal')).toHaveText('2nd place')
      await expect(page.getByTestId('inbox')).toHaveText('Ada has 2 messages from Bob')
      // count = 5: offset # renders count - offset
      for (let k = 0; k < 3; k++) await page.getByTestId('cart-add').click()
      await expect(page.getByTestId('party')).toHaveText('Ada and 4 guests')
      await expect(page.getByTestId('ordinal')).toHaveText('5th place')
      expect(errors).toEqual([])
    })

    test('nl: complex ICU follows Dutch rules; hostile-chars string falls back to en', async ({
      page,
    }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      await expect(page.getByTestId('multi')).toHaveText('Ann, Ben en Chi ontmoetten elkaar in Delft')
      await expect(page.getByTestId('party')).toHaveText('Er komt niemand')
      // complex.escapes is missing from nl/messages.json — en string baked into the nl bundle
      await expect(page.getByTestId('escapes')).toHaveText(
        'He said: "don\'t `break` \\ <this> & that" — 100% $done'
      )
      await page.getByTestId('cart-add').click()
      await page.getByTestId('cart-add').click()
      await expect(page.getByTestId('party')).toHaveText('Ada en één gast')
      await expect(page.getByTestId('ordinal')).toHaveText('2e plaats')
      await expect(page.getByTestId('inbox')).toHaveText('Ada heeft 2 berichten van Bob')
      expect(errors).toEqual([])
    })

    test('nl: t.rich renders real elements from ICU tags', async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      const rich = page.getByTestId('rich')
      await expect(rich).toHaveText('Lees de voorwaarden en de privacyverklaring, Ada.')
      // The tag callbacks produced actual DOM, not escaped markup.
      await expect(rich.locator('a[href="/terms"]')).toHaveText('voorwaarden')
      await expect(rich.locator('em')).toHaveText('privacyverklaring')
      // Rich messages stay reactive to their parameters.
      await page.getByLabel('name').fill('Grace')
      await expect(rich).toHaveText('Lees de voorwaarden en de privacyverklaring, Grace.')
      expect(errors).toEqual([])
    })

    test('nl: t.dynamic resolves runtime-computed keys, with fallback', async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      await expect(page.getByTestId('dynamic')).toHaveText('Het verzoek duurde te lang.')
      await page.getByTestId('error-next').click()
      await expect(page.getByTestId('dynamic')).toHaveText('Je hebt daar geen toegang toe.')
      // errors.unknown is missing from nl/messages.json -> en baked in at build time.
      await page.getByTestId('error-next').click()
      await expect(page.getByTestId('dynamic')).toHaveText('Something went wrong.')
      expect(errors).toEqual([])
    })

    test('nl: a passed t, an alias and a missing dynamic key show what the server rendered', async ({ page, request }) => {
      const errors = trackConsole(page)
      const html = await (await request.get(base + '/nl/')).text()
      const texts = {
        'passed-t': 'Het verzoek duurde te lang.',
        'passed-t-key': '1 artikel in je winkelwagen',
        'alias-t': 'Gesloten',
        'missing-key': 'errors.unlisted',
        'missing-dynamic': 'errors.unlisted',
      }
      for (const [id, text] of Object.entries(texts)) expect(html).toContain(`data-testid="${id}">${text}<`)
      await page.goto(base + '/nl/')
      await page.getByTestId('reason-next').click()
      await expect(page.getByTestId('missing-key')).toHaveText('Je hebt daar geen toegang toe.')
      await expect(page.getByTestId('missing-dynamic')).toHaveText('Je hebt daar geen toegang toe.')
      await expect(page.getByTestId('passed-t-key')).toHaveText('2 artikelen in je winkelwagen')
      await page.getByTestId('reason-next').click()
      await expect(page.getByTestId('missing-key')).toHaveText('errors.unlisted')
      for (const id of ['passed-t', 'alias-t', 'missing-dynamic']) await expect(page.getByTestId(id)).toHaveText(texts[id])
      expect(errors).toEqual([])
    })

    test('nl: provider and t work together after hydration and client navigation from a plain page to a formatted one', { tag: '@cross-browser' }, async ({ page }) => {
      const errors = trackConsole(page)
      const scripts = []
      page.on('response', (r) => new URL(r.url()).pathname.endsWith('.js') && scripts.push(r.text().catch(() => '')))
      const loadedRuntime = async () => runtimePartsIn((await Promise.all(scripts)).join('\n'))
      const urlRuntime = name === 'static' ? ['urlTables'] : []

      await page.goto(base + '/nl/plain')
      await expect(page.getByTestId('plain-visitor')).toHaveText('Fijn je te zien, Ada!')
      await expect(async () => {
        await page.getByTestId('plain-toggle').click()
        await expect(page.getByTestId('plain-toggle')).toHaveText('De notitie is open', { timeout: 1_000 })
      }).toPass()
      expect(await loadedRuntime()).toEqual(urlRuntime)

      await page.evaluate(() => (window.sameDocument = true))
      await page.getByTestId('formatted-link').click()
      await expect(page.getByTestId('rich')).toHaveText('Lees de voorwaarden en de privacyverklaring, Ada.')
      await page.getByTestId('cart-add').click()
      await expect(page.getByTestId('cart')).toHaveText('1 artikel in je winkelwagen')
      expect(await loadedRuntime()).toEqual(['icu', 'rich', ...urlRuntime])

      await page.goBack()
      await page.getByTestId('plain-toggle').click()
      await expect(page.getByTestId('plain-toggle')).toHaveText('De notitie is open')
      expect(await page.evaluate(() => window.sameDocument)).toBe(true)
      expect(errors).toEqual([])
    })

    test('locale switch link crosses trees with a full navigation', { tag: '@cross-browser' }, async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/en/')
      await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
      await page.evaluate(() => (window.sameDocument = true))
      await page.getByRole('link', { name: 'View in Dutch' }).click()
      await expect(page).toHaveURL(/\/nl\/?$/)
      await expectDutchHome(page)
      expect(await page.evaluate(() => window.sameDocument)).toBeUndefined()
      expect(errors).toEqual([])
    })

    test('no sentinel tokens in the rendered DOM', async ({ page }) => {
      const errors = trackConsole(page)
      await page.goto(base + '/nl/')
      await expectDutchHome(page)
      await expect(page.getByTestId('status-template')).toHaveText('Actief')
      await expect(page.getByTestId('status-dynamic')).toHaveText('Actief')
      const body = await page.evaluate(() => document.body.innerText)
      expect(body).not.toMatch(//)
      expect(body).not.toContain('home.')
      expect(body).not.toContain('status.')
      expect(errors).toEqual([])
    })
  })
}

test.describe('ssr only', () => {
  const base = `http://localhost:${process.env.E2E_SSR_PORT}`

  test('force-dynamic page re-renders per request and stays interactive', async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(base + '/nl/dynamic')
    const checkRender = async () => {
      await expect(page.locator('h1')).toHaveText('Per verzoek gerenderd')
      const renderedAt = page.locator('main > p').first()
      await expect(renderedAt).toHaveText(/^Deze pagina is server-side gerenderd om \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      await expect(page.getByTestId('status-template')).toHaveText('Actief')
      await (await hydrated(page.getByRole('button', { name: 'Wissel status' }))).click()
      await expect(page.getByTestId('status-template')).toHaveText('Pending')
      return renderedAt.textContent()
    }
    const first = await checkRender()
    await page.reload()
    const second = await checkRender()
    expect(second).not.toEqual(first)
    expect(errors).toEqual([])
  })

  test('root redirect honors Accept-Language', async ({ browser }) => {
    const ctx = await browser.newContext({ locale: 'nl', extraHTTPHeaders: { 'accept-language': 'nl' } })
    const page = await ctx.newPage()
    const errors = trackConsole(page)
    await page.goto(base + '/')
    await expect(page).toHaveURL(/\/nl\/?$/)
    await expectDutchHome(page)
    expect(errors).toEqual([])
    await ctx.close()
  })
})
