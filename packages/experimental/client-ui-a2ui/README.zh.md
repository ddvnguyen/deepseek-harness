---
description: "实验性 A2UI v1.0 浏览器渲染器：可信目录 React 组件、已定型 ```a2ui Markdown 围栏层、a2ui_render 工具行，以及把 userAction 作为 steer 发回 Session。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-a2ui

[English](README.md) | 中文

## 概述

A2UI 插件在 DSH 网页聊天中渲染结构化、可交互的卡片。智能体只能使用封闭的可信目录编写 JSON surface，可通过已定型的 ```` ```a2ui ```` 围栏或 `a2ui_render` 工具提交。按钮和表单会以结构化 userAction 的形式作为 steer 提示发回当前 Session。流式输出中的围栏、无效 JSON 和未收录组件都会回退为普通代码块。

## 使用本包

该包由 web-app bundle 作为 `ui-a2ui` 客户端行加载，并配合 `a2ui_render` Host 工具使用。它把 `a2ui` 键注册到 `conversation.chat.markdown.fence`，把 `a2ui_render` 键注册到 `tool.call.toolview`。

## 实现原理

`src/schema.ts` 校验 JSON 信封、协议版本、目录 id 和组件白名单。`src/client/catalog.tsx` 实现封闭目录，`src/client/surface.tsx` 为每个已定型载荷持有一个带严格校验的 `@a2ui/web_core` `MessageProcessor`，`src/client/steer.ts` 通过 `ctx.sessions.binding(sessionId).session.prompt` 发送操作。

## 已知限制与后续工作

只渲染 `TRUSTED_A2UI_COMPONENTS` 中的组件；没有图表、列表、图片或链接组件，`functionCall` 操作也没有远程执行器。
