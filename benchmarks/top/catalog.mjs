import { LOCALES, DEFAULT_LOCALE } from './locales.mjs'

export const TARGET_EN_RAW = 144 * 1024

const SCRIPTS = {
  latin: 'abcdefghijklmnoprstuvwyzáéíóúäöüçñ',
  arabic: 'ابتثجحخدذرزسشصضطظعغفقكلمنهويةءأإآى',
  cyrillic: 'абвгдежзийклмнопрстуфхцчшщыьэюяіє',
  greek: 'αβγδεζηθικλμνξοπρστυφχψω',
  hebrew: 'אבגדהוזחטיכלמנסעפצקרשת',
  thai: 'กขคงจฉชซญดตถทนบปผพฟมยรลวศสหอฮะาิีึืุูเแโใไ่้๊๋',
  cjk: '的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联言权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱党倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观争究包组造落视济喜离虽坐集编宝谈府拉黑且随格尽剑讲布杀微怕母调局根曾准团段终乐切级克精哪官示冷域读',
  hangul: '가나다라마바사아자차카타파하고노도로모보소오조초코토포호구누두루무부수우주추쿠투푸후기니디리미비시이지치키티피히',
}

const LOCALE_TEXT = {
  ar: { script: 'arabic', stretch: 0.8, extraWords: 0.12 },
  de: { script: 'latin', stretch: 1.3, extraWords: 0.05 },
  es: { script: 'latin', stretch: 1.15, extraWords: 0.2 },
  fr: { script: 'latin', stretch: 1.15, extraWords: 0.2 },
  pt: { script: 'latin', stretch: 1.12, extraWords: 0.18 },
  it: { script: 'latin', stretch: 1.12, extraWords: 0.18 },
  nl: { script: 'latin', stretch: 1.2, extraWords: 0.05 },
  pl: { script: 'latin', stretch: 1.25, extraWords: 0.05 },
  tr: { script: 'latin', stretch: 1.25, extraWords: 0 },
  ru: { script: 'cyrillic', stretch: 1.2, extraWords: 0.05 },
  uk: { script: 'cyrillic', stretch: 1.2, extraWords: 0.05 },
  ja: { script: 'cjk', stretch: 0.35, extraWords: 0.1 },
  ko: { script: 'hangul', stretch: 0.5, extraWords: 0.05 },
  zh: { script: 'cjk', stretch: 0.3, extraWords: 0 },
  id: { script: 'latin', stretch: 1.2, extraWords: 0.1 },
  vi: { script: 'latin', stretch: 0.9, extraWords: 0.35 },
  th: { script: 'thai', stretch: 1.0, extraWords: 0.05 },
  cs: { script: 'latin', stretch: 1.1, extraWords: 0 },
  sv: { script: 'latin', stretch: 1.1, extraWords: 0 },
  hu: { script: 'latin', stretch: 1.3, extraWords: 0 },
  ro: { script: 'latin', stretch: 1.15, extraWords: 0.1 },
  el: { script: 'greek', stretch: 1.2, extraWords: 0.1 },
  he: { script: 'hebrew', stretch: 0.9, extraWords: 0 },
}

export const COVERAGE = {
  en: 1, ar: 1, de: 1, es: 1, fr: 1, pt: 0.97, it: 0.95, nl: 0.97, pl: 0.9, tr: 0.92,
  ru: 0.95, uk: 0.8, ja: 0.93, ko: 0.85, zh: 0.9, id: 0.7, vi: 0.6, th: 0.45, cs: 0.55,
  sv: 0.75, hu: 0.4, ro: 0.5, el: 0.35, he: 0.3,
}

const UI_WORDS = (
  'the a to of and your you is in for this on with be can are not it that or your will by from all at ' +
  'an have more if as new no our we has one any been when was only use these other into its may their them ' +
  'save cancel delete edit add remove create update close open back next continue submit confirm search filter ' +
  'sort view show hide share copy report vote review reviews rating ratings comment comments reply post posts ' +
  'account profile settings preferences notifications privacy security billing plan plans subscription payment ' +
  'invoice invoices email password username sign log in out up member members community communities server ' +
  'servers app apps listing listings page pages team teams owner owners moderator admin user users guest ' +
  'link links url website tag tags category categories language languages region time date today week month ' +
  'year day hour minute ago now soon later free premium pro upgrade downgrade trial cancelled active pending ' +
  'expired verified unverified approved rejected featured trending popular top newest oldest results result ' +
  'empty found loading error errors failed success successfully please try again something went wrong ' +
  'cannot could not unable required optional invalid valid characters least most must should between ' +
  'description title name details overview about help support contact terms policy guidelines rules ' +
  'learn more read see all less load manage connect disconnect enable disable enabled disabled allow ' +
  'block blocked banned ban unban warning warnings note notes draft drafts publish published unpublished ' +
  'analytics stats statistics views clicks visitors growth chart total average daily weekly monthly ' +
  'export import download upload file files image images banner icon avatar color theme dark light ' +
  'mode default custom changes change saved unsaved discard keep sure want permanently action actions ' +
  'cannot undone history activity recent latest updates update available version notification message ' +
  'messages inbox send sent received invite invited join joined leave left follow followers following ' +
  'like likes votes voted vote count number status online offline members joined since created updated'
).split(/\s+/)

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashString(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

const SYLLABLES = ['ra', 'lo', 'ven', 'ti', 'mar', 'qu', 'est', 'on', 'pli', 'dor', 'sa', 'ne', 'gru', 'fal', 'ish', 'ent', 'ab', 'co', 'mi', 'tor', 'ul', 'pre', 'ver', 'ka', 'sion', 'ble', 'ment', 'in', 'ex', 'pro']

function englishVocabulary(size) {
  const random = mulberry32(17)
  const words = [...new Set(UI_WORDS)]
  const seen = new Set(words)
  while (words.length < size) {
    const n = 2 + Math.floor(random() * 3)
    let w = ''
    for (let i = 0; i < n; i++) w += SYLLABLES[Math.floor(random() * SYLLABLES.length)]
    if (!seen.has(w)) {
      seen.add(w)
      words.push(w)
    }
  }
  return words
}

const VOCABULARY = englishVocabulary(1000)
const ZIPF_S = 1.05
const ZIPF_CDF = (() => {
  const weights = VOCABULARY.map((_, r) => 1 / Math.pow(r + 1, ZIPF_S))
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  return weights.map((w) => (acc += w / total))
})()

function pickWord(random) {
  const x = random()
  let lo = 0
  let hi = ZIPF_CDF.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ZIPF_CDF[mid] < x) lo = mid + 1
    else hi = mid
  }
  return VOCABULARY[lo]
}

const SYLLABLE_COUNT = 48
const syllableCache = new Map()
function localeSyllables(locale) {
  if (syllableCache.has(locale)) return syllableCache.get(locale)
  const alphabet = [...SCRIPTS[LOCALE_TEXT[locale].script]]
  const random = mulberry32(hashString('syllables:' + locale))
  const out = Array.from({ length: SYLLABLE_COUNT }, () => {
    const n = 1 + Math.floor(random() * 3)
    let s = ''
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(random() * alphabet.length)]
    return s
  })
  syllableCache.set(locale, out)
  return out
}

const translatedWords = new Map()
function translateWord(word, locale) {
  const key = locale + ':' + word
  if (translatedWords.has(key)) return translatedWords.get(key)
  const { stretch } = LOCALE_TEXT[locale]
  const syllables = localeSyllables(locale)
  const random = mulberry32(hashString(key))
  const length = Math.max(1, Math.round(word.length * stretch + (random() - 0.5) * 2))
  let out = ''
  while ([...out].length < length) out += syllables[Math.floor(random() * syllables.length)]
  translatedWords.set(key, out)
  return out
}

const PARAMS = ['name', 'count', 'date', 'user', 'amount', 'server', 'limit']
const TAGS = ['link', 'b', 'em', 'code']
const SELECT_OPTIONS = ['app', 'group', 'other']
const PHRASE_POOL = 2500
const PHRASE_S = 0.5
const PHRASES = (() => {
  const random = mulberry32(99)
  return Array.from({ length: PHRASE_POOL }, () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => pickWord(random)))
})()
const PHRASE_CDF = (() => {
  const weights = PHRASES.map((_, r) => 1 / Math.pow(r + 1, PHRASE_S))
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  return weights.map((w) => (acc += w / total))
})()

function pickPhrase(random) {
  const x = random()
  let lo = 0
  let hi = PHRASE_CDF.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (PHRASE_CDF[mid] < x) lo = mid + 1
    else hi = mid
  }
  return PHRASES[lo]
}

function words(random, min, max) {
  const length = min + Math.floor(random() * (max - min + 1))
  const out = []
  while (out.length < length) out.push(...pickPhrase(random).slice(0, length - out.length))
  return out.map((w) => ({ w }))
}

function sentence(random) {
  const r = random()
  if (r < 0.38) return words(random, 1, 3)
  if (r < 0.8) return words(random, 4, 11)
  if (r < 0.96) return words(random, 12, 28)
  return words(random, 40, 70)
}

function insertAt(random, parts, part) {
  const at = Math.floor(random() * (parts.length + 1))
  return [...parts.slice(0, at), part, ...parts.slice(at)]
}

function makeMessage(random) {
  const r = random()
  if (r < 0.66) return { kind: 'plain', parts: sentence(random) }
  if (r < 0.82) {
    const name = PARAMS[Math.floor(random() * PARAMS.length)]
    const param = name === 'count' ? 'total' : name
    return { kind: 'param', params: [param], parts: insertAt(random, words(random, 3, 12), { p: param }) }
  }
  if (r < 0.88) {
    return {
      kind: 'plural',
      params: ['count'],
      parts: insertAt(random, words(random, 0, 6), { plural: 'count', body: words(random, 1, 3) }),
    }
  }
  if (r < 0.91) {
    return {
      kind: 'select',
      params: ['type'],
      parts: insertAt(random, words(random, 1, 5), {
        select: 'type',
        options: Object.fromEntries(SELECT_OPTIONS.map((o) => [o, words(random, 1, 4)])),
      }),
    }
  }
  const tag = TAGS[Math.floor(random() * TAGS.length)]
  const second = random() < 0.25 ? TAGS[(TAGS.indexOf(tag) + 1) % TAGS.length] : null
  let parts = insertAt(random, words(random, 4, 16), { tag, body: words(random, 1, 4) })
  if (second) parts = insertAt(random, parts, { tag: second, body: words(random, 1, 3) })
  const params = random() < 0.3 ? ['name'] : []
  if (params.length) parts = insertAt(random, parts, { p: 'name' })
  return { kind: 'rich', params, tags: second ? [tag, second] : [tag], parts }
}

const pluralCategories = (locale) => new Intl.PluralRules(locale).resolvedOptions().pluralCategories

function render(parts, locale, random) {
  const extra = locale === DEFAULT_LOCALE ? 0 : LOCALE_TEXT[locale].extraWords
  const out = []
  const word = (w) => (locale === DEFAULT_LOCALE ? w : translateWord(w, locale))
  for (const part of parts) {
    if (part.w) {
      out.push(word(part.w))
      if (extra && random() < extra) out.push(word(pickWord(random)))
    } else if (part.p) out.push(`{${part.p}}`)
    else if (part.tag) out.push(`<${part.tag}>${render(part.body, locale, random)}</${part.tag}>`)
    else if (part.plural) {
      const forms = pluralCategories(locale).map((category) => {
        const body = render(part.body, locale, random)
        const text = category === 'one' ? body : `# ${body}${locale === DEFAULT_LOCALE ? 's' : ''}`
        return `${category} {${text}}`
      })
      out.push(`{${part.plural}, plural, =0 {${render(part.body.slice(0, 1), locale, random)}} ${forms.join(' ')}}`)
    } else if (part.select) {
      const options = Object.entries(part.options).map(([o, body]) => `${o} {${render(body, locale, random)}}`)
      out.push(`{${part.select}, select, ${options.join(' ')}}`)
    }
  }
  const text = out.join(' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const KEY_WORDS = ['title', 'description', 'label', 'placeholder', 'hint', 'empty', 'error', 'success', 'button', 'tooltip', 'heading', 'subtitle', 'body', 'cta', 'confirm', 'cancel', 'warning', 'info', 'count', 'summary']

function keyName(random, used) {
  for (;;) {
    const a = pickWord(random).replace(/[^a-z]/g, '') || 'item'
    const b = KEY_WORDS[Math.floor(random() * KEY_WORDS.length)]
    const name = a + b.charAt(0).toUpperCase() + b.slice(1)
    if (!used.has(name)) {
      used.add(name)
      return name
    }
  }
}

export const USED_GROUPS = {
  'nav.main': 22, 'nav.userMenu': 16, 'common.actions': 24, 'common.pagination': 12, 'search.box': 10,
  'footer.links': 24, 'footer.legal': 8,
  'home.hero': 10, 'home.features': 24, 'home.stats': 8, 'home.trending': 30, 'home.categories': 40, 'home.newsletter': 12,
  'listing.card': 22, 'listing.header': 16, 'listing.about': 22, 'listing.actions': 26, 'listing.tabs': 12,
  'reviews.list': 40, 'reviews.form': 30, 'reviews.summary': 16, 'reports.dialog': 30, 'forms.validation': 24,
  'search.intro': 6, 'search.filters': 50, 'search.sort': 10, 'search.results': 26, 'search.empty': 8,
  'dashboard.header': 8, 'dashboard.sidebar': 26, 'settings.general': 46, 'settings.notifications': 36,
  'settings.privacy': 30, 'settings.danger': 16, 'billing.plans': 40, 'meta.pages': 12,
}

export const STATUS_GROUPS = ['listing.header', 'reviews.list', 'search.results', 'billing.plans']
export const STATUS_VALUES = ['active', 'pending', 'expired', 'banned']

const FILLER_NAMESPACES = ['admin', 'moderation', 'onboarding', 'analytics', 'legal', 'blog', 'docs', 'errors', 'emails', 'partners', 'developers', 'webhooks', 'teams', 'auctions', 'support', 'changelog', 'badges', 'integrations']
const FILLER_GROUPS = ['overview', 'table', 'dialog', 'form', 'empty', 'toasts', 'details', 'filters', 'wizard', 'help']

function buildSpec() {
  const random = mulberry32(42)
  const groups = []
  const addGroup = (path, count) => {
    const used = new Set()
    const entries = Array.from({ length: count }, () => [keyName(random, used), makeMessage(random)])
    if (STATUS_GROUPS.includes(path)) {
      entries.push(['status', Object.fromEntries(STATUS_VALUES.map((v) => [v, { kind: 'plain', parts: words(random, 1, 3) }]))])
    }
    groups.push({ path, entries })
  }
  for (const [path, count] of Object.entries(USED_GROUPS)) addGroup(path, count)
  let raw = estimateRaw(groups)
  for (let i = 0; raw < TARGET_EN_RAW; i++) {
    const ns = FILLER_NAMESPACES[i % FILLER_NAMESPACES.length]
    const group = FILLER_GROUPS[Math.floor(i / FILLER_NAMESPACES.length) % FILLER_GROUPS.length]
    const suffix = i >= FILLER_NAMESPACES.length * FILLER_GROUPS.length ? String(i) : ''
    addGroup(`${ns}.${group}${suffix}`, 14 + Math.floor(random() * 20))
    raw = estimateRaw(groups)
  }
  return groups
}

function setPath(root, path, value) {
  const parts = path.split('.')
  let node = root
  for (const p of parts.slice(0, -1)) node = node[p] ||= {}
  node[parts.at(-1)] = value
}

function renderGroups(groups, locale) {
  const random = mulberry32(hashString('render:' + locale))
  const coverage = COVERAGE[locale]
  const dropRandom = mulberry32(hashString('drop:' + locale))
  const root = {}
  for (const { path, entries } of groups) {
    if (coverage < 1 && dropRandom() > coverage + 0.15) continue
    const node = {}
    for (const [key, message] of entries) {
      if (coverage < 1 && dropRandom() > coverage + 0.1) continue
      node[key] = message.parts
        ? render(message.parts, locale, random)
        : Object.fromEntries(Object.entries(message).map(([k, m]) => [k, render(m.parts, locale, random)]))
    }
    if (Object.keys(node).length) setPath(root, path, node)
  }
  return root
}

function estimateRaw(groups) {
  return Buffer.byteLength(JSON.stringify(renderGroups(groups, DEFAULT_LOCALE)))
}

export function buildCatalog() {
  const groups = buildSpec()
  const messages = Object.fromEntries(LOCALES.map((locale) => [locale, renderGroups(groups, locale)]))
  const meta = {}
  for (const { path, entries } of groups) {
    for (const [key, message] of entries) {
      if (message.parts) meta[`${path}.${key}`] = { kind: message.kind, params: message.params || [], tags: message.tags || [] }
    }
  }
  return { messages, meta, groups: groups.map(({ path, entries }) => ({ path, keys: entries.map(([k]) => k) })) }
}
