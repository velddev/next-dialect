import 'next-dialect'

declare module 'next-dialect' {
  interface DialectMessages {
    "home.cart.items": { params: { "count": number }; tags: never };
    "home.cart.total": { params: { "amount": number; "due": Date | number }; tags: never };
    "home.greeting": { params: { "name": string | number }; tags: never };
    "home.rank": { params: { "place": number }; tags: never };
    "legal.plain": { params: {}; tags: "b" };
    "legal.terms": { params: { "name": string | number }; tags: "link" };
    "plan.count": { params: { "n": number }; tags: never };
    "plan.current": { params: { "tier": "pro" | "team" | (string & {}) }; tags: never };
    "plan.strict": { params: { "tier": "pro" | "team" }; tags: never };
    "title": { params: {}; tags: never };
  }
  interface DialectNamespaces {
    "home": true;
    "home.cart": true;
    "legal": true;
    "plan": true;
  }
}

declare module 'next-intl' {
  interface AppConfig {
    Messages: {
      "title": "Welcome";
      "home": {
        "greeting": "Hello, {name}!";
        "cart": {
          "items": "{count, plural, =0 {Your cart is empty} one {# item} other {# items}}";
          "total": "{amount, number, ::currency/USD} due {due, date, medium} at {due, time, short}";
        };
        "rank": "{place, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}";
      };
      "plan": {
        "current": "{tier, select, pro {Pro plan} team {Team plan} other {Free plan}}";
        "strict": "{tier, select, pro {Pro plan} team {Team plan}}";
        "count": "{n, plural, one {one} other {{n} things}}";
      };
      "legal": {
        "terms": "Read the <link>terms</link>, {name}.";
        "plain": "<b>Bold</b> move";
      };
    };
  }
}
