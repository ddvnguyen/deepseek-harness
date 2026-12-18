---
description: "按会话的 billion-context（bili）开关选择，供组合或调试 biliContext 服务的客户端与维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bili-session

[English](README.md) | 中文

## 摘要

本包拥有每个 Session 的一个粘性、默认关闭的选择：该对话的模型流量是否由 billion-context（bili）压缩。选择持久化在 Session 日志中，并由 `biliContext` 投影折叠，因此 Session API、Web 徽章与 `bili-native` 拦截在重启、恢复与分叉后读取同一值。ON 会话否决原生 `compaction-basic`；OFF 会话失去已注册的 bili 工具并保留原生压缩。

<a id="use-this-package"></a>
## 使用本包

在任何把部分对话路由经过 bili 的组合中，将该服务与 Session 存储及投影注册表一起挂载：

```yaml
- name: '@deepseek-ai/dsh-session'
- name: '@deepseek-ai/dsh-session-projection'
- name: '@deepseek-ai/dsh-bili-session'
```

### 组合

| 接口 | 约定 |
|---|---|
| `ctx.biliContext.enabled(sessionId)` | `bili-native` 的读取面：仅当存活 Session 的日志选择 bili 开启时返回 `true`；未知 Session 读为关闭 |
| `ctx.biliContext.select(session, enabled)` | 在空白 Session 上记录选择；第一轮 `turn/start` 出现后抛错 |
| `biliContext` 投影值 | 会话头徽章的客户端可见布尔值；选择开启前为 `false` |
| `compaction/veto` 监听器 | ON 会话返回 `true`，使 `compaction-basic` 跳过自动与手动压缩；否则以 `next()` 委托 |
| `agent/created` 监听器 | 将显式父选择继承进空白子智能体会话，并以作用域 `tools.restrict({ deny })` 拒绝 OFF Agent 的 `compress` / `decompress` / `acp_status`（仅已注册子集） |

选择仅在 Session 空白时可写：第一轮之前最后一个 `bili-context/selected` 事件生效，之后 `select` 抛错。Fork 经复制的日志前缀继承；子智能体子会话在创建时继承其头部记录的父 Session 选择。

### 故障与恢复

缺少投影注册表时插件不起作用：`inject` 使光纤保持挂起，不注册任何内容。没有选择事件的 Session 在所有读取面均为关闭，包括冷读取。工具拒绝仅命名 Agent 创建时已注册的工具；同一进程中之后注册的 bili 工具不会追溯拒绝该 Agent。

-----

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务：投影单元、`enabled` / `select` / `applyToAgent`、否决与工具拒绝接线 |
| [`tests/bili-session.spec.ts`](tests/bili-session.spec.ts) | 行为规格：默认关闭、仅空白可编辑、首轮锁定、恢复折叠、否决、工具拒绝、继承 |

## 模型体验

该选择改变 OFF Agent 可见的工具（无 bili 工具）以及原生压缩是否运行（ON 会话永不运行）。它不增加提示文本，也不产生模型可见事件；`biliContext` 投影值仅为宿主/客户端状态。

## 已知限制与待办

- Session API 字段（`SessionCreateRequest.biliContext`）、新建会话开关与只读会话头徽章是后续切片；本包提供它们读取的持久服务与投影。
- 档案包接线（不使用全局 billion-context 包挂载 `bili-native` 与本服务）是后续切片。
- 工具拒绝在 `agent/created` 时求值；Agent 创建之后注册的工具不在其限制范围内。

## 开发说明

测试直接挂载 Session 存储、投影注册表、系统提示与工具运行时，并在真实 Session 上铸造作用域 Agent 界面；以 `corepack pnpm exec vitest run packages/session/bili-session/tests/bili-session.spec.ts` 运行。
