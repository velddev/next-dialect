export const LISTING_IDS = ['alpha', 'beta']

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
      { group: 'home.trending', hidden: 0.3 },
      { group: 'home.categories', hidden: 0.5 },
      { group: 'home.newsletter', hidden: 0.4 },
      { group: 'listing.card' },
    ],
  },
  {
    name: 'listing',
    route: 'listing/[id]',
    path: 'listing/' + LISTING_IDS[0],
    title: 1,
    server: [{ group: 'listing.header', sync: true }, { group: 'listing.about' }],
    client: [
      { group: 'listing.actions', hidden: 0.4 },
      { group: 'listing.tabs' },
      { group: 'reviews.list', hidden: 0.3 },
      { group: 'reviews.form', hidden: 0.7 },
      { group: 'reviews.summary' },
      { group: 'reports.dialog', hidden: 1 },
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
      { group: 'listing.card' },
      { group: 'common.pagination' },
      { group: 'search.empty', hidden: 1 },
    ],
  },
  {
    name: 'settings',
    route: 'dashboard/settings',
    path: 'dashboard/settings',
    title: 3,
    server: [{ group: 'dashboard.header' }],
    client: [
      { group: 'dashboard.sidebar' },
      { group: 'settings.general', hidden: 0.2 },
      { group: 'settings.notifications' },
      { group: 'settings.privacy', hidden: 0.3 },
      { group: 'settings.danger', hidden: 1 },
      { group: 'forms.validation', use: 18, hidden: 1 },
      { group: 'billing.plans', hidden: 0.5 },
    ],
  },
]

export const META_GROUP = 'meta.pages'
