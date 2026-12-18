import 'next-dialect'

declare module 'next-dialect' {
  interface DialectMessages {
    "hostile": { params: {}; tags: never };
    "onlyInEn": { params: {}; tags: never };
    "ordinal": { params: { "place": number }; tags: never };
    "params": { params: { "name": string | number }; tags: never };
    "plain": { params: {}; tags: never };
    "plural": { params: { "count": number; "host": string | number }; tags: never };
    "rich": { params: { "name": string | number }; tags: "link" };
    "script": { params: {}; tags: never };
    "select": { params: { "tier": "pro" | (string & {}) }; tags: never };
  }
}
