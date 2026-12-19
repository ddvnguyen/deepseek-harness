---
description: "Experimental A2UI v1.0 browser renderer: trusted-catalog React components, settled ```a2ui Markdown fence layer, a2ui_render tool row, and userAction steering back into the Session."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-a2ui

English | [中文](README.zh.md)

## Summary

The A2UI plugin renders structured, interactive cards in the DSH web chat. Agents author JSON surfaces calling only the closed trusted catalog, either in a settled ```` ```a2ui ```` fence or through the `a2ui_render` tool. Buttons and forms send structured user actions back to the active Session as steering prompts. Streaming fences, malformed JSON and uncatalogued components fall back to the ordinary code block.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The optional [`a2ui-bundle`](../a2ui-bundle/README.md) loads this package as the `ui-a2ui` client row alongside the `a2ui_render` host tool when it is enabled. It registers the `a2ui` key into `conversation.chat.markdown.fence` and the `a2ui_render` key into `tool.call.toolview`.

## Understand the implementation

`src/types.ts` validates the JSON envelope, protocol version, catalog id and component allowlist. `src/client/catalog.tsx` implements the closed catalog, `src/client/surface.tsx` owns one `@a2ui/web_core` `MessageProcessor` per settled payload with strict validation, `src/client/fence.tsx` and `src/client/tool-row.tsx` mount the surface, and `src/client/steer.ts` sends an action through `ctx.sessions.binding(sessionId).session.prompt`.

## Model Experience

None, as the browser renderer and steering callback register no model input; the `a2ui_render` host tool owns the model-visible tool schema and skill.

#### KV Cache effect

The browser renderer adds no tool schemas, prompt text or request content.

## Known Limitations and Deferred Work

- Only the components in `TRUSTED_A2UI_COMPONENTS` render; there is no chart, list, image or link component, and `functionCall` actions have no remote executor.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
