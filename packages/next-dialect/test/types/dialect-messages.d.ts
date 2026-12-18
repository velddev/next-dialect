import 'next-dialect'

declare module 'next-dialect' {
  interface DialectMessages {
    "home.cart.items": { params: { "count": number }; tags: never };
    "home.cart.total": { params: { "amount": number; "due": Date | number }; tags: never };
    "home.greeting": { params: { "name": string | number }; tags: never };
    "home.rank": { params: { "place": number }; tags: never };
    "legal.nested": { params: { "count": number; "name": string | number; "sender": "me" | (string & {}) }; tags: "b" | "i" | "link" };
    "legal.plain": { params: {}; tags: "b" };
    "legal.terms": { params: { "name": string | number }; tags: "link" };
    "plan.count": { params: { "n": number }; tags: never };
    "plan.current": { params: { "tier": "pro" | "team" | (string & {}) }; tags: never };
    "plan.strict": { params: { "tier": "pro" | "team" }; tags: never };
    "title": { params: {}; tags: never };
  }
}
