---
description: "Operate Chromium through Obscura's stealth engine with one supervised browser per live Session."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-browser-use-obscura

English | [中文](README.zh.md)

## Summary

Use [Obscura](https://github.com/h4ckf0r0day/obscura) as this Session's browser engine. The provider starts one engine per live Session under a small Bun supervisor, waits for its CDP endpoint, and bridges it to the model through the pinned Playwright MCP server (or Obscura's native MCP server). Dispose the Session and the supervisor stops the exact engine process group. This published experimental package activates only when explicitly mounted.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount both entries before creating or resuming a Session, in a profile composition that supplies Agents, tools, system prompts, and the working-directory service. Loading or reloading this provider does not adopt Sessions that are already active.

```yaml
- name: '@deepseek-ai/dsh-browser-use'
- name: '@deepseek-ai/dsh-experimental-browser-use-obscura'
  config:
    mode: launch
    bridge: playwright
    executablePath: /mnt/workspace/bin/obscura
```

`mode: launch` starts one engine per live Session. `mode: attach` connects one Session to an existing browser debugging endpoint and never starts an engine. The `bridge` selects the MCP server that exposes the browser: `playwright` drives a launched engine through `@playwright/mcp --cdp-endpoint`, while `native` exposes `obscura mcp` directly over stdio.

| Field | Default | Meaning |
|---|---|---|
| `mode` | required | `launch` or `attach`, fixed for this provider activation |
| `endpoint` | required for attach | Existing browser debugging endpoint |
| `bridge` | `playwright` | `playwright` or `native`; launch mode only |
| `stealth` | `false` | Enable the engine's stealth identity |
| `allowPrivateNetwork` | `false` | Permit fetches to loopback and private addresses |
| `executablePath` | `OBSCURA_PATH`, then `PATH` | Obscura executable |
| `bunPath` | `BUN_PATH`, then `PATH` | Bun executable that runs the supervisor |
| `toolCallTimeoutMs` | MCP client default | Per-call timeout in milliseconds |

The engine blocks loopback and private addresses by default. Local pages and test fixtures need `allowPrivateNetwork: true`. The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-experimental-browser-use-obscura) lists accepted fields.

### Headless RSI overlay

`packages/bundle/headless` stays browser-free. Opt a one-shot or replay task in with the overlay, which mounts both the browser seam and this provider:

```sh
dsh --profile headless --patch ./packages/experimental/browser-use-obscura/cordis.patch.obscura.yml --dump-config
```

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`apply()` never calls `ctx.browserUse.register`: the shared runtime's `mountSessionMcp` owns that registration once per provider instance. In launch mode the MCP server command is Bun running `src/supervisor.ts`, so each live Session gets its own supervisor process inside that Session's working directory. The supervisor creates a private temporary directory there, spawns `obscura serve --port 0 --host 127.0.0.1 --ready-file …`, and waits for the published `{host, port, websocket_path}` record. It then spawns the pinned Playwright MCP CLI with `--browser chromium --cdp-endpoint ws://…`, leaving standard input, output, and error inherited so MCP traffic never passes through the supervisor. When the bridge exits, the host signals it, or standard input closes, the supervisor terminates the engine's process group (`SIGTERM` → grace → `SIGKILL`) and removes its temporary directory.

The shared [browser-use runtime](../browser-use-runtime/README.md) owns awaited Agent initialization, per-Session serialization, and cleanup; the [MCP client](../../mcp/mcp-client/README.md) owns transport, discovery, and result projection. Attachment mode runs the Playwright MCP server under the host Node executable and inherits no engine.

The supervisor ships as TypeScript and runs under Bun, because it must start the engine and the bridge as one supervised pair. The published package therefore requires Bun on the host that launches a browser.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser use](../../../docs/subsystems/browser-use.md) — provider selection and Session ownership.
- [Browser-use service](../../browser-use/browser-use/README.md) — exclusive provider registration.
- [Playwright MCP provider](../browser-use-playwright-mcp/README.md) — the same MCP bridge without Obscura.
- [Obscura](https://github.com/h4ckf0r0day/obscura) — engine installation and stealth behavior.

-----

<a id="model-experience"></a>
## Model Experience

### Browser tools and screenshots

#### What the model sees

Tools keep their upstream names and JSON schemas under `mcp__obscura__<tool>`; the `playwright` bridge exposes the pinned Playwright MCP catalog and `native` exposes Obscura's own catalog. Text and screenshots use the normal tool-result pipeline and Session log. Screenshots require an attachment store and an image-capable model route; other routes receive the MCP image diagnostic. The MCP client also exposes resource helpers and attributed server instructions, shown only after this Session owns a connection.

#### Token effect

The catalog, resource helpers, and server instructions add tool definitions and prompt text. Calls add arguments, text, and admitted images to Session history. Inline image bytes stay outside model-visible history.

#### KV Cache effect

An unchanged catalog preserves its tool-definition prefix. Results append to history; changing the bridge or provider catalog can reduce prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Chromium-compatible engine only; Obscura's own CDP surface defines available operations.
- The supervisor requires Bun; Node alone cannot host a launched engine.
- Private-network fetches are blocked unless `allowPrivateNetwork` is enabled, which weakens SSRF protection for that Session.
- Attachment exclusivity is local to this provider instance. Other processes and browser users can still modify the same pages.
- A disconnected MCP client is not retried; create a new Session or unload and resume the existing one.
- Cancellation does not undo navigation, clicks, or other actions already delivered to the browser.
- Tool schemas follow the pinned experimental dependencies and carry no DSH stability promise.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/obscura.e2e.ts` needs `DSH_OBSCURA_EXECUTABLE` (default `/mnt/workspace/bin/obscura`) and a `bun` on `PATH`; it self-skips otherwise. Set `DSH_TEST_TMPDIR` to keep its scratch directories inside the workspace disk instead of the repository `.tmp` folder.

</details>
