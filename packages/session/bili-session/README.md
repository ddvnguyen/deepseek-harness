---
description: "Per-conversation billion-context (bili) on/off selection for clients and maintainers composing or debugging the biliContext service."
kind: "package-reference"
---

# @deepseek-ai/dsh-bili-session

English | [中文](README.zh.md)

## Summary

This package owns one sticky, default-off choice per Session: whether billion-context (bili) compresses that conversation's model traffic. The choice is durable in the Session log and folded by the `biliContext` projection, so the Session API, the web badge, and the `bili-native` intercept all read the same value after restart, resume, and fork. ON sessions veto native `compaction-basic`; OFF sessions lose the registered bili tools and keep native compaction.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service beside the session store and the projection registry in any composition that routes some conversations through bili:

```yaml
- name: '@deepseek-ai/dsh-session'
- name: '@deepseek-ai/dsh-session-projection'
- name: '@deepseek-ai/dsh-bili-session'
```

### Composition

| Surface | Contract |
|---|---|
| `ctx.biliContext.enabled(sessionId)` | The `bili-native` read face: `true` only for a live Session whose log selects bili on; unknown Sessions read off |
| `ctx.biliContext.select(session, enabled)` | Records the choice on a blank Session; throws once the first `turn/start` exists |
| `biliContext` projection value | Client-visible boolean for the Session header badge; `false` until selected on |
| `compaction/veto` listener | Returns `true` for ON sessions only when `bili-native` is composed in this process (Loader entry present and enabled), so `compaction-basic` skips auto and manual compaction; delegates with `next()` otherwise, including when `bili-native` is absent |
| `agent/created` listener | Inherits an explicit parent selection into a blank subagent child Session and denies `compress` / `decompress` / `acp_status` for OFF Agents via scoped `tools.restrict({ deny })` over the registered subset |

Selections are writable only while the Session is blank: the last `bili-context/selected` event before the first turn wins, and `select` throws after it. Forks inherit through their copied log prefix; subagent children inherit the parent Session recorded in their header at creation.

### Failures and recovery

The plugin is inert without the projection registry: `inject` keeps the fiber pending and nothing registers. A Session with no selection event reads off everywhere, including cold readers. Tool denial names only tools registered at Agent creation; a bili tool registered later in the same process is not retroactively denied for that Agent. Re-selecting a still-blank Session re-applies gating to its live Agents: ON lifts the stored restriction, OFF denies the registered subset anew.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service: projection unit, `enabled` / `select` / `applyToAgent`, veto and tool-deny wiring |
| [`tests/bili-session.spec.ts`](tests/bili-session.spec.ts) | Behavior specs: default off, blank-only edits, first-turn lock, resume fold, veto, tool denial, inheritance |

<a id="configuration"></a>
## Configuration

`BiliContextService` accepts a `defaultEnabled` boolean (default `false`). A lane that wants billion-context on by default for new sessions sets `defaultEnabled: true` in its overlay (`bili-session` entry config). The ON default is recorded in the Session log when the Agent is created; Sessions that started without a recorded selection stay off. The per-session toggle, log durability, inheritance, veto, and tool gating remain unchanged, and other lanes stay off.

## Model Experience

### Tool list and native compaction

#### What the model sees

The selection itself adds no prompt text and no model-visible events; the `biliContext` projection value is host/client state only. Its effects reach the model indirectly: an OFF Agent does not see the registered bili tools (`compress` / `decompress` / `acp_status`) in its tool list, and an ON Session (with `bili-native` composed) never sees native compaction replace its history, while an OFF Session keeps the usual `compaction-basic` behavior owned by the compaction packages.

#### Token effect

Indirect only: this package injects no text. Tool denial removes bili tool definitions and results from OFF requests; the veto avoids summarizer calls for ON Sessions but leaves their history uncompressed, so later prompts can carry more history than a natively compacted Session.

#### KV Cache effect

The selection adds no prompt-prefix text, so flipping it does not by itself disturb the KV cache. Downstream, the changed tool list (OFF) and the uncompacted history (ON) alter later request assembly exactly as those mechanisms do in their owning packages.

## Known Limitations and Deferred Work

- The Session API field (`SessionCreateRequest.biliContext`), the new-session toggle, and the read-only header badge are follow-up slices; this package supplies the durable service and projection they read.
- Profile bundle wiring (mounting `bili-native` plus this service without the global billion-context bundle) is a follow-up slice.
- Tool denial is evaluated at `agent/created`; tools registered after an Agent is created are outside that Agent's restriction.

### Dev Note

Tests mount the session store, projection registry, system prompt, and tool runtime directly and mint scoped Agent faces over real Sessions; run them with `corepack pnpm exec vitest run packages/session/bili-session/tests/bili-session.spec.ts`.
