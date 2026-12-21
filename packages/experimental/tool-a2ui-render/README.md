---
description: "Model-facing a2ui_render tool that validates A2UI v1.0 payloads against the trusted catalog and returns a compact surface summary for the client row to render."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-a2ui-render

English | [中文](README.zh.md)

## Summary

The `a2ui_render` tool lets an agent present an interactive A2UI surface without pasting JSON into prose. Its arguments carry the A2UI messages and optional title; validation rejects uncatalogued components, foreign catalog ids and unsupported versions before the call is recorded, and the client tool row renders the produced surface. The result reports only the surface id and component count.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

The optional [`a2ui-bundle`](../a2ui-bundle/README.md) mounts the tool as `tool-a2ui-render` when it is enabled. Tools are registered with the name `a2ui_render` and accept `{ messages, title? }`; the plugin also registers the bundled `a2ui-ui` skill.

## Understand the implementation

`src/index.ts` registers one `defineTool` entry and runs `validateA2uiValue` from `@deepseek-ai/dsh-client-ui-a2ui/src/types.ts`; `src/skill.ts` registers the `a2ui-ui` skill from `skills/a2ui-ui.md`. Invalid payloads throw `ToolArgsError` with the diagnosis code and message.

## Model Experience

### A2UI render tool and skill

#### What the model sees

While the bundle is enabled, `a2ui_render` declares `{ messages, title? }` and returns `{ surfaceId, components }`. The skill catalog lists `a2ui-ui`, whose load returns the trusted-catalog authoring guide covering components, data binding, forms and userAction steering. Malformed payloads fail with a diagnosis in the tool result.

#### Token effect

Enabling adds the `a2ui_render` schema to tool declarations and one `a2ui-ui` entry to the skill catalog. Loading the skill appends the roughly 7.7K-character `a2ui-ui.md` guide; each call sends its messages in the arguments and appends the short JSON summary result.

#### KV Cache effect

Enabling or disabling the bundle changes the tool declarations and skill catalog, so later requests cannot reuse an earlier request prefix. Skill loads and tool calls append to the transcript after the stable common prefix.

## Known Limitations and Deferred Work

- The tool does not execute remote `functionCall` actions; only `event` actions submitted through the client become Session steering prompts.
- Validation checks the closed trusted catalog, protocol version `1.0` and catalog id before recording a call; arbitrary custom components are rejected.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
