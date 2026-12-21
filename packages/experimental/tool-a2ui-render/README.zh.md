---
description: "面向模型的 a2ui_render 工具，按可信目录校验 A2UI v1.0 载荷，并返回精简的 surface 摘要供客户端行渲染。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-a2ui-render

[English](README.md) | 中文

## 概述

`a2ui_render` 工具让智能体无需把 JSON 贴进正文即可展示可交互的 A2UI surface。其参数包含 A2UI 消息和可选标题；在调用被记录前，校验会拒绝未收录组件、外部目录 id 和不支持的版本，客户端的工具行则负责渲染生成的 surface。工具结果只报告 surface id 和组件数量。

## 目录

- [使用本包](#use-this-package)
- [实现原理](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>

## 使用本包

可选 [`a2ui-bundle`](../a2ui-bundle/README.zh.md) 启用后把该工具挂载为 `tool-a2ui-render`。工具注册名为 `a2ui_render`，接受 `{ messages, title? }`；插件还注册随附的 `a2ui-ui` skill。

<a id="understand-the-implementation"></a>

## 实现原理

`src/index.ts` 注册一个 `defineTool` 条目，并调用 `@deepseek-ai/dsh-client-ui-a2ui/src/types.ts` 的 `validateA2uiValue`；`src/skill.ts` 从 `skills/a2ui-ui.md` 注册 `a2ui-ui` skill。无效载荷会抛出带有诊断代码和信息的 `ToolArgsError`。

<a id="model-experience"></a>

## 模型体验

### A2UI 渲染工具与 skill

#### 模型可见内容

启用该 bundle 后，`a2ui_render` 声明 `{ messages, title? }` 并返回 `{ surfaceId, components }`。skill 目录列出 `a2ui-ui`，加载后返回涵盖组件、数据绑定、表单和 userAction steer 的可信目录编写指南。无效载荷会在工具结果中给出诊断。

#### Token 影响

启用会把 `a2ui_render` schema 加入工具声明，并在 skill 目录增加一个 `a2ui-ui` 条目。加载 skill 会追加约 7.7K 字符的 `a2ui-ui.md` 指南；每次调用在参数中发送消息，并追加简短的 JSON 摘要结果。

#### KV Cache 影响

启用或关闭该 bundle 会改变工具声明和 skill 目录，后续请求无法复用之前的请求前缀。skill 加载与工具调用都追加在稳定的公共前缀之后。

<a id="known-limitations-and-deferred-work"></a>

## 已知限制与后续工作

- 该工具不执行远程 `functionCall` 操作；只有客户端提交的 `event` 操作会成为 Session 的 steer 提示。
- 校验会在记录调用前检查封闭的可信目录、协议版本 `1.0` 和目录 id；任意自定义组件都会被拒绝。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
