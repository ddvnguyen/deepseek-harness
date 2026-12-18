---
description: "Model-facing a2ui_render tool that validates A2UI v1.0 payloads against the trusted catalog and returns a compact surface summary for the client row to render."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-a2ui-render

English | [中文](README.zh.md)

## Summary

The `a2ui_render` tool lets an agent present an interactive A2UI surface without pasting JSON into prose. Its arguments carry the A2UI messages and optional title; validation rejects uncatalogued components, foreign catalog ids and unsupported versions before the call is recorded, and the client tool row renders the produced surface. The result reports only the surface id and component count.

## Use this package

The bundle mounts the tool as `tool-a2ui-render` in the base composition and in the web-agent presets. Tools are registered with the name `a2ui_render` and accept `{ messages, title? }`.

## Understand the implementation

`src/index.ts` registers one `defineTool` entry and runs `validateA2uiValue` from `@deepseek-ai/dsh-client-ui-a2ui`. Invalid payloads throw `ToolArgsError` with the diagnosis code and message.

## Known Limitations and Deferred Work

The tool does not execute remote `functionCall` actions; only `event` actions submitted through the client become Session steering prompts.
