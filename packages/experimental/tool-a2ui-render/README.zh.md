---
description: "面向模型的 a2ui_render 工具，按可信目录校验 A2UI v1.0 载荷，并返回精简的 surface 摘要供客户端行渲染。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-a2ui-render

[English](README.md) | 中文

## 概述

`a2ui_render` 工具让智能体无需把 JSON 贴进正文即可展示可交互的 A2UI surface。其参数包含 A2UI 消息和可选标题；在调用被记录前，校验会拒绝未收录组件、外部目录 id 和不支持的版本，客户端的工具行则负责渲染生成的 surface。工具结果只报告 surface id 和组件数量。

## 使用本包

bundle 在基础组合和 web-agent 预设中把该工具挂载为 `tool-a2ui-render`。工具注册名为 `a2ui_render`，接受 `{ messages, title? }`。

## 实现原理

`src/index.ts` 注册一个 `defineTool` 条目，并调用 `@deepseek-ai/dsh-client-ui-a2ui` 的 `validateA2uiValue`。无效载荷会抛出带有诊断代码和信息的 `ToolArgsError`。

## 已知限制与后续工作

该工具不执行远程 `functionCall` 操作；只有客户端提交的 `event` 操作会成为 Session 的 steer 提示。
