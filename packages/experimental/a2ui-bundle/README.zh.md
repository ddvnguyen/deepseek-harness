---
description: "在聊天客户端中启用实验性可交互 A2UI v1.0 界面。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-a2ui-bundle

[English](README.md) | 中文

## 概述

该可选 bundle 组合了可信目录 A2UI v1.0 浏览器渲染器、`a2ui_render` Host 工具、已定型的 ```a2ui Markdown 围栏和 `userAction` steer。随附配置默认关闭；在插件页选择它即可启用。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在 Web 或 Desktop 中打开插件 → 更多 → 实验性插件，启用 **A2UI 界面**。开关会把 `ui-a2ui` 客户端行和 `tool-a2ui-render` Host 行加入 profile；关闭时移除两者。

智能体可以调用 `a2ui_render`，或返回包含 JSON `createSurface`/`updateComponents` 载荷的已定型 ```a2ui 围栏。只有封闭的可信目录会被渲染：布局与展示组件（`Column`、`Row`、`Card`、`Text`、`Badge`、`Metric`、`DataTable`、`DiffSummary`、`Tabs`、`Divider`、`AcEvidenceReport`）以及交互控件（`Button`、`TextField`、`Select`、`Checkbox`、`Form`）。按钮和表单会把结构化 `userAction` 事件作为 steer 提示发回当前 Session。无效 JSON、流式输出中的围栏和未收录组件都会回退为普通代码块。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 插入 `ui-a2ui` 浏览器插件（[`client-ui-a2ui`](../client-ui-a2ui/README.zh.md)）和 `tool-a2ui-render` Host 工具（[`tool-a2ui-render`](../tool-a2ui-render/README.zh.md)）。作为可选 bundle 安装后，管理页可以发现这些包，但默认 profile 不会选择它们。客户端插件把 `a2ui` 键注册到 `conversation.chat.markdown.fence`，把 `a2ui_render` 键注册到 `tool.call.toolview`；Host 工具使用同一套可信目录信封校验。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`client-ui-a2ui`](../client-ui-a2ui/README.zh.md)
- [`tool-a2ui-render`](../tool-a2ui-render/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

Indirectly, through the [`a2ui_render` tool](../tool-a2ui-render/README.zh.md), which owns model context and results.

#### KV Cache effect

启用该 bundle 会在请求中加入 `a2ui_render` 工具 schema 和 `a2ui-ui` skill；浏览器渲染器本身不增加请求内容。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

- 目录是封闭的，除交互控件外只读；没有图表、列表、图片、链接或滑块组件，`functionCall` 操作也没有远程执行器。
- steer 需要打开的 Session 绑定；Session 关闭时点击会显示可见错误，不会排队任何内容。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
