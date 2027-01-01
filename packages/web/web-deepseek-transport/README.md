# @deepseek-ai/dsh-web-deepseek-transport

Internal shared authentication and redirect-rejecting HTTP transport for DeepSeek web provider plugins (`@deepseek-ai/dsh-web-deepseek-api` and `@deepseek-ai/dsh-web-search-deepseek`).

Neither provider package depends on the other, and `@deepseek-ai/dsh-web` stays free of DeepSeek-specific dependencies.

## Exports

- `hasDeepSeekWebCredential`, `isDeepSeekWebAuthReady` — presence and readiness checks over ordered `ctx.deepseekAuth` candidates.
- `dispatchDeepSeekWeb` — resolves the first present candidate, enforces `waitToSend` and `recordRequest`, and sends the request with `redirect: 'error'`.
- `sendDeepSeekWebRequest` — sends an already-authorized POST request with `redirect: 'error'`, composed caller/revocation cancellation, HTTP error extraction, and account 401 invalidation, parameterized by provider-specific error messages.
- `resolveCredential`, `throwIfAborted`, `searchAborted` — cancellation-aware credential resolution and abort helpers.
- `isRecord`, `invalidResponse` — JSON narrowing and malformed-response error helpers.
