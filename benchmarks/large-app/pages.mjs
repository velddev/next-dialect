export const PRODUCT_IDS = ['alpha', 'beta']

export const LAYOUT = {
  client: [
    { group: 'nav.main' },
    { group: 'nav.userMenu', hidden: 0.8 },
    { group: 'search.box' },
    { group: 'common.actions', use: 16, hidden: 0.5 },
  ],
  server: [{ group: 'footer.links' }, { group: 'footer.legal' }],
}

export const PAGES = [
  {
    name: 'home',
    route: '',
    path: '',
    title: 0,
    server: [{ group: 'home.hero' }, { group: 'home.features' }, { group: 'home.stats', sync: true }],
    client: [
      { group: 'home.highlights', hidden: 0.3 },
      { group: 'home.categories', hidden: 0.5 },
      { group: 'home.newsletter', hidden: 0.4 },
      { group: 'product.card' },
    ],
  },
  {
    name: 'product',
    route: 'product/[id]',
    path: 'product/' + PRODUCT_IDS[0],
    title: 1,
    server: [{ group: 'product.header', sync: true }, { group: 'product.about' }],
    client: [
      { group: 'product.actions', hidden: 0.4 },
      { group: 'product.tabs' },
      { group: 'questions.list', hidden: 0.3 },
      { group: 'questions.form', hidden: 0.7 },
      { group: 'questions.summary' },
      { group: 'returns.dialog', hidden: 1 },
      { group: 'forms.validation', use: 18, hidden: 1 },
    ],
  },
  {
    name: 'search',
    route: 'search',
    path: 'search',
    title: 2,
    server: [{ group: 'search.intro', sync: true }],
    client: [
      { group: 'search.filters', hidden: 0.6 },
      { group: 'search.sort', hidden: 0.8 },
      { group: 'search.results' },
      { group: 'product.card' },
      { group: 'common.pagination' },
      { group: 'search.empty', hidden: 1 },
    ],
  },
  {
    name: 'settings',
    route: 'account/settings',
    path: 'account/settings',
    title: 3,
    server: [{ group: 'account.header' }],
    client: [
      { group: 'account.sidebar' },
      { group: 'settings.general', hidden: 0.2 },
      { group: 'settings.notifications' },
      { group: 'settings.privacy', hidden: 0.3 },
      { group: 'settings.danger', hidden: 1 },
      { group: 'forms.validation', use: 18, hidden: 1 },
      { group: 'checkout.shipping', hidden: 0.5 },
    ],
  },
]

export const META_GROUP = 'meta.pages'
