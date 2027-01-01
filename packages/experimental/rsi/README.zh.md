---
description: "定义可编辑的 dsh 表面，在隔离 worktree 中评估任务，提取遥测数据并运行 replay 基准测试。"
kind: "package-reference"
---

# @deepseek-ai/dsh-rsi

[English](README.md) | 中文

## 概述

在采用某项 `dsh` 配置前先测量它：用 SurfaceSpec 描述可编辑表面，在隔离的 git worktree 中运行固定任务，并读取计费 token、compaction 与 guard 触发遥测。把候选 overlay 与组合后的配置档案比较，避免整行 patch 静默丢弃已有键；随后用确定性命令评分器重放 dev 与 held-out 任务。本包是评估工具，不是运行时插件；它只写入临时根目录，实时运行需要 `DEEPSEEK_API_KEY`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

该工具在不污染生产状态的前提下测量 agent 配置：

- **SurfaceSpec**：声明六个可通过 `--patch` / Cordis overlay 真正打补丁的 `dsh` 表面：`dsh_instructions`、`dsh_system_prompt`、`dsh_guard`、`dsh_compaction`、`dsh_tools_mode`、`skill`。
- **Worktree 评估器**：在隔离的 git worktree 中运行单个任务，使用 `DSH_HOME`/`DSH_AGENTS_HOME` 覆盖、`DSH_PERMISSION_MODE=danger-full-access` 与启动时凭据。
- **配置守卫**：比较 `--dump-config-schema` / `--dump-config` 输出，避免整行 overlay 替换静默丢弃已有键。
- **遥测提取**：读取 `--json` 的 `step_end.usage` 计费 token，以及持久化 `session.vN.jsonl[.zstd]` 日志中的 compaction 与 `repeat-tool-reminder` 事件（`--json` 投影不包含这两项）。
- **Replay 基准测试**：使用 `benchmarks/mmx-replay/` 中的命令评分器重放确定性任务。
- **MMX 运行评分**：移植的 MMX 运行评分器，按来源权重重归一化的结果、验证、效率与身份分量，加上层级预算、期望分与模型适配标签，由 golden 向量固定。

```bash
# Build the package
pnpm --filter @deepseek-ai/dsh-rsi build

# Run tests
pnpm --filter @deepseek-ai/dsh-rsi test
```

从 TypeScript 针对一个任务评估一项表面：

```typescript
import { evaluate } from '@deepseek-ai/dsh-rsi'

const result = await evaluate('./surface.json', './task.json', {
  // Defaults to /mnt/workspace/tmp/rsi-eval; override per run.
  tmpRoot: '/mnt/workspace/tmp/rsi-eval',
})
console.log(result.passed, result.metrics.totalTokens)
```

SurfaceSpec 描述六个可编辑表面。至少必须存在一项；每一项都映射到组合配置档案中的 loader 行 id：

| 表面 | Loader 行 | 字段 |
|---|---|---|
| `dsh_instructions` | `agent-instructions` | `maxBytes`；`appendText` 作为 worktree 的 `AGENTS.local.md` 写入（该行没有自由文本字段） |
| `dsh_system_prompt` | `system-prompt` | `personaPrefix` |
| `dsh_guard` | `repeat-tool-reminder` | `thresholds`、`argumentsPreviewChars` |
| `dsh_compaction` | `tool-result-pruner`、`image-offload` | `thresholdChars`、`headChars`、`tailChars`、`imageOffloadEnabled` |
| `dsh_tools_mode` | `tool-executor-ptc` / `tool-executor-native` | `executor`、`maxParallelSubCalls`（共享的 `tools` 行不接受这两者） |
| `skill` | `skill-filesystem` | `name`、`path`、`priority`、`enabled`（以 `includeDefaultRoots: false` 挂载） |

```json
{
  "name": "concise-guard",
  "version": "1.0.0",
  "surfaces": {
    "dsh_system_prompt": { "personaPrefix": "Be concise." },
    "dsh_guard": { "repeatToolReminder": { "thresholds": [3, 5, 8] } },
    "dsh_compaction": { "toolResultPruner": { "thresholdChars": 8192 } }
  },
  "model": { "provider": "deepseek-official", "model": "deepseek-flash" },
  "limits": { "maxDurationMs": 600000 }
}
```

评估器把它渲染为顶层 Cordis patch 数组（`--patch` overlay）：

```yaml
- id: system-prompt
  config:
    personaPrefix: "Be concise."
- id: repeat-tool-reminder
  config:
    thresholds: [3, 5, 8]
```

`model` 还接受自定义 provider 路由字段：`api`、`baseURL`、`apiKeyEnv`、`displayName`、`models`（每项接受 `id`，以及可选的 `name`/`input`/`contextWindow`/`maxTokens`/`reasoningEfforts`）和 `envFile`。这些字段会为该路由生成 `llm-pi-ai` provider profile；若 provider 为 `deepseek-official`，则在 `llm-deepseek` 行上生成 `baseURL`/`apiKeyEnv`。`envFile`（例如 `~/.dsh/.env`）用于提供被隔离的 `DSH_HOME` 本会隐藏的凭据变量。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`evaluate(specPath, taskPath, options)` 在隔离 worktree 中运行一个任务：

1. 在 `<tmpRoot>/worktrees` 下创建 git worktree。
2. 应用任务的 setup 文件/命令，并追加 `AGENTS.local.md` 指令。
3. 写入 `.rsi-overlay.patch.yml`，并在隔离的 `DSH_HOME`/`DSH_AGENTS_HOME`、`DSH_PERMISSION_MODE=danger-full-access` 和透传的启动时凭据（`DEEPSEEK_API_KEY`/`DEEPSEEK_BASE_URL`、pin 的 `apiKeyEnv` 以及其 `envFile` 中的条目）下启动 `dsh --profile headless --patch <overlay> --json <prompt>`（headless 禁用凭据存储，因此一次性任务从环境变量读取密钥）。
4. 把 NDJSON stdout 写入 `<tmpRoot>/telemetry/<task>-<ts>.ndjson`，解析 `<DSH_HOME>/sessions/<projectKey>/<sessionId>/` 下的持久化 session 日志，并提取计费用量。
5. 运行任务评分器。通过/失败取决于评分器自身退出码与 `expectExitCode`（默认 0）及可选 `expectOutput` 子串的比较，绝不取决于 `dsh` 进程退出码；后者单独记录在 `error` 中。

`buildOverlayEntries`、`renderOverlayYaml`、`buildIsolatedEnv`、`runGrader`、`resolveSessionPath` 以及 `projectKeyForEval`/`encodeSegmentForEval`（session 后端 `projectKey`/`encodeSegment` 的精确移植）为便于测试而导出。

### 隔离保证

- **Git worktree**：每次评估都在独立的 worktree 中运行，保留主工作区；结束后移除，除非设置 `preserveWorktree`。
- **DSH_HOME 覆盖**：session 持久化落在独立的 sessions 根目录下。
- **DSH_AGENTS_HOME 覆盖**：agent 状态与技能从独立根目录加载，并且 `skill-filesystem` 只挂载 `customSkillDirs`（`includeDefaultRoots: false`）。
- **临时根目录**：默认为 `/mnt/workspace/tmp/rsi-eval`（可用 `tmpRoot` 或 `RSI_TMP_ROOT` 覆盖）；不会写入 `/tmp` 或仓库检出目录。

### 遥测提取

```typescript
import { extractTelemetry } from '@deepseek-ai/dsh-rsi'

const summary = extractTelemetry('run.ndjson', 'session.v4.jsonl.zstd', durationMs)
// summary.promptTokens / completionTokens / totalTokens come from
// step_end usage; summary.compactions / tokensFreedByCompaction from
// compaction/summary shadowedTokenCount and compaction/prune shadow prices;
// summary.repeatReminders counts user/message injections stamped
// { kind: 'repeat-tool-reminder' }.
```

- **Token 用量**：来自 `--json` 的每步及累计 prompt/completion token。
- **Compaction 事件**：`compaction/summary` shadow price、独立的 `compaction/prune` shadow price，以及 `compaction/end` 失败详情。
- **Guard 触发**：`repeat-tool-reminder` 注入次数。
- **步骤耗时**：每次运行的总实际耗时。

### 配置守卫

```typescript
import { guardOverlayWholeRowReplacement } from '@deepseek-ai/dsh-rsi'

// Compose headless with and without the overlay; fail when a whole-row
// replacement drops incumbent keys.
const diff = guardOverlayWholeRowReplacement('headless', 'candidate.patch.yml')
```

`--patch` 条目会替换整行 `config` 而不是合并，因此只重述多键行中某一个键的 overlay 会静默丢弃其余键。守卫会在评估 overlay 之前按行 id 报告被丢弃的键。

### Replay 基准测试

```typescript
import { runBenchmark, runTask } from '@deepseek-ai/dsh-rsi'

// Dev set only by default; held-out tasks stay out of the iteration loop.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json')
// Include the held_out set for a final validation pass.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json', { includeHeldOut: true })
```

每个任务提示都写明评分器检查的确切产物（提示/评分器不一致会在评审中被拒绝）。10 个 dev 与 5 个 held-out 任务逐字节固定到 `deepseek-harness`、`moct` 与 `multica-x` 的真实 commit；每个任务携带 `source.repo`、`source.commit`、`source.path` 与 git blob SHA-1，使每个来源固定项都可离线校验。`source.parentCommit` 标记作为 setup 的修复前状态；`source.test` 记录固定的上游验收测试；`source.excerpt` 以 SHA-256 记录确切的函数/文件摘录。

任务集混合了 `fix`（真实上游 bug 修复，由该 commit 自带的 `node:test` 或 `python3 -I` 测试评分）、`multi-step`、`tool-loop`（跨六个真实脚本的重复编辑，带每文件日志，触发 `repeat-tool-reminder`）和 `compaction-pressure`（分块读取真实的 40 KB session 日志与 schema）。每个评分器都经验证在修复前 setup 上失败、在固定的修复状态上通过；评分器只使用 Node/Python 标准库与 POSIX 工具，临时目录位于隔离 worktree 内部。`packages/experimental/rsi/tests/benchmark-sources.spec.ts` 会重新校验 blob hash、任务数量、仓库覆盖范围以及 suite/单任务副本一致性。

- [源码](src/index.ts)
- [测试](tests/)

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验性包](../README.zh.md)：包状态与交付规则。
- [SurfaceSpec 源码](src/surface-spec.ts)：表面与基准测试 schema 的校验规则。
- [Replay 任务集](../../../benchmarks/mmx-replay/benchmark-suite.json)：固定的 dev 与 held-out 任务定义。
- [MMX 评分源码](src/scoring.ts)：移植的确定性运行评分器。

-----

<a id="model-experience"></a>
## 模型体验

### RSI 评估工具

#### 模型看到的内容

本包不注册任何提示、工具或 schema。其评估器针对任务 worktree 启动 `dsh --profile headless --json --patch <overlay>`，并检查该次运行的 NDJSON stdout 与持久化 session 日志；模型输入只会通过候选 SurfaceSpec overlay 与评估器写入的任务文件发生变化。

#### Token 影响

评估器不改变请求 token。它报告来自 `step_end.usage` 的计费 token、compaction shadow price 与 `repeat-tool-reminder` 注入，以便比较候选配置与基线的 token 成本。

#### KV Cache 影响

评估运行使用全新的隔离 `DSH_HOME` 与 worktree 路径，因此不会复用生产对话的前缀。本包不修改生产请求；任何缓存影响都来自被评估的 SurfaceSpec overlay。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

本包是实验性的，不提供产品支持承诺。API 可能随时变更。实验性状态独立于可选交付；完整状态定义见 [packages/experimental/README.zh.md](../README.zh.md#status)。

- **无并行评估**：仅顺序执行；并行 worktree 需要协调。
- **无增量缓存**：每次评估都从头运行，不缓存中间结果。
- **CI 中无实时冒烟测试**：单任务 headless 冒烟测试需要 `DEEPSEEK_API_KEY`；缺少密钥时以单元测试、类型检查和约束证据替代。
- **评分器类型**：只支持基于命令的评分器；基于文件内容与 LLM 的评分器尚在计划中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
