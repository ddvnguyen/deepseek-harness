---
description: "Shared DeepSeek web authentication and redirect-rejecting HTTP transport library for DeepSeek web provider plugins."
kind: "package-library"
---

# @deepseek-ai/dsh-web-deepseek-transport

## Summary

Shared authentication and redirect-rejecting HTTP transport library consumed by `@deepseek-ai/dsh-web-deepseek-api` and `@deepseek-ai/dsh-web-search-deepseek`. It resolves ordered `ctx.deepseekAuth` candidates, enforces request pacing and pre-dispatch recording hooks, sends POST requests with `redirect: 'error'`, and maps abort, revocation, HTTP, and invalid-response failures to `WebError`. Neither provider package depends on the other, and `@deepseek-ai/dsh-web` stays free of DeepSeek-specific dependencies.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import this library from DeepSeek web provider packages instead of duplicating credential resolution, abort handling, or redirect-rejecting `fetch` dispatch.

### Exports

- `hasDeepSeekWebCredential`, `isDeepSeekWebAuthReady` — presence and readiness checks over ordered `ctx.deepseekAuth` candidates.
- `dispatchDeepSeekWeb` — resolves the first present candidate, enforces `waitToSend` and `recordRequest`, and sends the request with `redirect: 'error'`.
- `sendDeepSeekWebRequest` — sends an already-authorized POST request with `redirect: 'error'`, composed caller/revocation cancellation, HTTP error extraction, and account 401 invalidation, parameterized by provider-specific error messages.
- `resolveCredential`, `throwIfAborted`, `searchAborted` — cancellation-aware credential resolution and abort helpers.
- `isRecord`, `invalidResponse` — JSON narrowing and malformed-response error helpers.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package entry is [src/index.ts](src/index.ts). Provider packages pass their own error-message builders and optional protocol headers (`x-api-key` for Messages search, `Authorization` only for Search/Fetch APIs) so wire behavior and diagnostics remain unchanged.

</details>

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- This is an internal shared transport library for DeepSeek web provider packages and registers no Cordis plugin or `ctx` service.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
