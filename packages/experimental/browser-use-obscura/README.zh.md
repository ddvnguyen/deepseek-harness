---
description: "通过 Obscura 隐身引擎操作 Chromium，每个实时 Session 拥有一个受监督的浏览器。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-browser-use-obscura

[English](README.md) | 中文

## 摘要

使用 [Obscura](https://github.com/h4ckf0r0day/obscura) 作为该 Session 的浏览器引擎。提供方在一个小型 Bun 监督进程下为每个实时 Session 启动一个引擎，等待其 CDP 端点就绪，然后通过固定版本的 Playwright MCP 服务器（或 Obscura 原生 MCP 服务器）把它暴露给模型。销毁 Session 时，监督进程会停止该引擎的精确进程组。这个已发布的实验性包只有在被显式挂载时才会启用。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与推迟工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在创建或恢复 Session 之前挂载两个条目，并使用提供 Agent、工具、系统提示与工作目录服务的 Profile 组合。加载或重新加载此提供方不会接管已经活跃的 Session。

```yaml
- name: '@deepseek-ai/dsh-browser-use'
- name: '@deepseek-ai/dsh-experimental-browser-use-obscura'
  config:
    mode: launch
    bridge: playwright
    executablePath: /mnt/workspace/bin/obscura
```

`mode: launch` 为每个实时 Session 启动一个引擎。`mode: attach` 让一个 Session 连接到已有的浏览器调试端点，且从不启动引擎。`bridge` 选择向模型暴露浏览器的 MCP 服务器：`playwright` 通过 `@playwright/mcp --cdp-endpoint` 驱动已启动的引擎，而 `native` 直接通过 stdio 暴露 `obscura mcp`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mode` | 必填 | `launch` 或 `attach`，在该提供方激活期间固定 |
| `endpoint` | attach 模式必填 | 已有的浏览器调试端点 |
| `bridge` | `playwright` | `playwright` 或 `native`；仅用于 launch 模式 |
| `stealth` | `false` | 启用引擎的隐身身份 |
| `allowPrivateNetwork` | `false` | 允许访问回环与私有地址 |
| `executablePath` | `OBSCURA_PATH`，其后 `PATH` | Obscura 可执行文件 |
| `bunPath` | `BUN_PATH`，其后 `PATH` | 运行监督进程的 Bun 可执行文件 |
| `toolCallTimeoutMs` | MCP 客户端默认值 | 每次调用的超时毫秒数 |

引擎默认阻止回环与私有地址。本地页面与测试夹具需要 `allowPrivateNetwork: true`。[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-experimental-browser-use-obscura)列出了可接受字段。

### Headless RSI 叠加层

`packages/bundle/headless` 保持无浏览器。使用该叠加层让一次性或回放任务选择性启用，它会同时挂载浏览器接缝与此提供方：

```sh
dsh --profile headless --patch ./packages/experimental/browser-use-obscura/cordis.patch.obscura.yml --dump-config
```

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

`apply()` 从不调用 `ctx.browserUse.register`：共享运行时的 `mountSessionMcp` 每个提供方实例只负责一次注册。在 launch 模式下，MCP 服务器命令是 Bun 运行 `src/supervisor.ts`，因此每个实时 Session 都会在自己的工作目录中获得一个监督进程。监督进程在那里创建私有临时目录，启动 `obscura serve --port 0 --host 127.0.0.1 --ready-file …`，并等待发布的 `{host, port, websocket_path}` 记录。随后它以 `--browser chromium --cdp-endpoint ws://…` 启动固定版本的 Playwright MCP CLI，并保持标准输入、输出与错误继承，因此 MCP 流量从不经过监督进程。当桥接进程退出、宿主向其发送信号或标准输入关闭时，监督进程终止引擎的进程组（`SIGTERM` → 宽限 → `SIGKILL`）并删除自己的临时目录。

共享的[浏览器运行时](../browser-use-runtime/README.md)负责等待式 Agent 初始化、按 Session 串行化与清理；[MCP 客户端](../../mcp/mcp-client/README.md)负责传输、发现与结果投影。附加模式使用宿主 Node 可执行文件运行 Playwright MCP 服务器，且不启动引擎。

监督进程以 TypeScript 发布并在 Bun 下运行，因为它必须把引擎与桥接进程作为一个受监督的整体启动。因此已发布的包要求启动浏览器的宿主具备 Bun。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [浏览器使用](../../../docs/subsystems/browser-use.zh.md) —— 提供方选择与 Session 归属。
- [浏览器使用服务](../../browser-use/browser-use/README.zh.md) —— 独占提供方注册。
- [Playwright MCP 提供方](../browser-use-playwright-mcp/README.zh.md) —— 不带 Obscura 的同一 MCP 桥接。
- [Obscura](https://github.com/h4ckf0r0day/obscura) —— 引擎安装与隐身行为。

-----

<a id="model-experience"></a>
## 模型体验

### 浏览器工具与截图

#### 模型看到什么

工具保留其上游名称与 JSON Schema，位于 `mcp__obscura__<tool>` 之下；`playwright` 桥接暴露固定版本的 Playwright MCP 目录，`native` 暴露 Obscura 自己的目录。文本与截图使用常规工具结果管线与 Session 日志。截图需要附件存储与支持图像的模型路由；其他路由会收到 MCP 图像诊断。MCP 客户端还会暴露资源助手与带有归属的服务器指令，且仅在该 Session 拥有连接后显示。

#### Token 影响

目录、资源助手与服务器指令会增加工具定义与提示文本。调用会把参数、文本与被接纳的图像加入 Session 历史。内联图像字节不进入模型可见历史。

#### KV 缓存影响

未变的目录会保持其工具定义前缀。结果会追加到历史；切换桥接或提供方目录可能降低前缀复用。

## 已知限制与推迟工作

<a id="known-limitations-and-deferred-work"></a>

- 仅支持 Chromium 兼容引擎；可用操作由 Obscura 自己的 CDP 面定义。
- 监督进程需要 Bun；仅凭 Node 无法承载已启动的引擎。
- 除非启用 `allowPrivateNetwork`，否则阻止私有网络访问，这会削弱该 Session 的 SSRF 防护。
- 附加独占性仅限本提供方实例。其他进程与浏览器使用者仍可修改同一页面。
- 断开的 MCP 客户端不会重试；请创建新 Session，或卸载并恢复现有 Session。
- 取消操作不会撤销已送达浏览器的导航、点击或其他动作。
- 工具 Schema 跟随固定版本的实验性依赖，不提供 DSH 稳定性承诺。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者工作上下文——点击展开</summary>

`tests/obscura.e2e.ts` 需要 `DSH_OBSCURA_EXECUTABLE`（默认 `/mnt/workspace/bin/obscura`）以及 `PATH` 上的 `bun`；否则自动跳过。设置 `DSH_TEST_TMPDIR` 可让其临时目录留在工作区磁盘，而不是仓库的 `.tmp` 目录。

</details>
