# TokPulse

> **Zero-risk, 100% local offline multi-agent Token & Prompt Cache analytics dashboard + CLI.**
>
> **零风控、100% 本地只读的多 Agent Token 用量与 Prompt Cache 分析仪表盘与 CLI 工具。**

[![License: MIT](https://img.shields.io/badge/License-MIT-0EA5E9.svg)](./LICENSE)
[![Node.js >= 22.15](https://img.shields.io/badge/Node.js-%3E%3D22.15-2563EB.svg)](https://nodejs.org/)
[![Offline & Zero Risk](https://img.shields.io/badge/Network-100%25%20Local%20Offline-10B981.svg)](#zero-risk-architecture--零风控安全承诺)

---

## Why TokPulse? / 为什么做 TokPulse？

如果你同时使用 **Claude Code、Codex CLI、Antigravity IDE / CLI、OpenCode、DeepSeek Harness、Gemini CLI、Copilot CLI、Cline / Roo Code / Kilo Code** 等多个编码 Agent，你最关心的通常是：

1. **各 Agent × 各模型**到底消耗了多少新鲜输入、缓存读取、缓存写入（含 5m / 1h）与输出/思考推理 Token？
2. **Prompt Cache 命中率、上下文复用倍率与净缓存节省金额**是多少？
3. **绝对不会触发 Google / Anthropic / OpenAI / Cursor 的账号风控**！

TokPulse 在深入审计同类项目后采用全本地被动只读架构设计（审计报告见 [docs/TOKSCALE_AUDIT.md](./docs/TOKSCALE_AUDIT.md)），做到 **0 外网请求、0 OAuth 触碰、0 Cookie 窃取、0 私有接口轮询、0 第三方后端原生二进制依赖**。

---

## Key Features / 核心特性

### 1. Physical Zero-Risk Architecture / 物理级零风控设计
- **默认 0 次外网请求**：扫描与看板启动全程离线，仅在显式执行 `refresh-pricing` 时请求公开 LiteLLM 价格 JSON（无任何凭据与遥测）。
- **零凭据触碰**：不读取或刷新任何 OAuth 令牌，不读取浏览器或 VS Code `state.vscdb` Cookie（Cursor 云端爬虫按策略永久禁用，仅支持用户手动导出 CSV 离线导入）。
- **零进程窥探与 Hook 注入**：Antigravity 采用纯只读 SQLite + 零依赖本地 Protobuf 解码；不调用私有 `/api/oauth/usage` 或云端配额接口；绝不修改任何 IDE/CLI 配置文件。
- **纵深本地安全**：SQLite 强制 `readOnly: true` + `PRAGMA query_only = ON` + `busy_timeout = 0`；Web 服务默认绑定 `127.0.0.1`，只允许回环主机，内置 `Host` 防 DNS 重绑定校验、路径穿越防护与 CSV 表格公式注入防护。

### 2. Accurate Multi-Agent Accounting / 严谨的计价与去重口径
- **整单长上下文阶梯计价**：按整单 `input + cacheRead + cacheWrite` 触发 Anthropic `>200k` / OpenAI `>272k` / Gemini `>200k` 阶梯费率，内置 **424 个模型**离线价目基准（冷启动离线开箱即用）。
- **精细缓存统计**：完整保留 Claude 5m + 1h 写缓存与流式分片合并、Codex `cache_write_input_tokens` 与跨 `.jsonl`/`.jsonl.zst`/`archived_sessions` 自动去重、DeepSeek Harness RFC 8878 多帧 Zstd 解码与分支 `seedLength` 防重算、Gemini headless 互斥防双算。
- **防碰撞与非传染聚合**：采用 JSON 元组分组键（兼容 Windows `C:\` 中文路径及 `qwen2.5:32b` 冒号标签）、`(client, sessionId)` 联合会话键、以及非传染性完整覆盖子集缓存口径。

### 3. Minimalist Dual-Palette Dashboard / 极简冷暖双色调仪表盘
- **冷色调**（晴空瓷白 / 石墨冰蓝）与 **暖色调**（晨光暖杏 / 炭火琥珀）顶部一键切换，且各自完整适配 **浅色 / 深色** 外观。
- 自定义渐变 SVG 节律趋势图（Token 堆叠 + 缓存命中率平滑曲线 / 成本 USD / 24h 节律）、缓存命中率渐变圆环、可排序响应式 `Agent × 模型` 明细表（带分时或按日微曲线及原生弹窗下钻）、365 天全宽节律热力图与跨 Agent 重点会话追踪。

---

## Supported Local Agents / 支持的本地 Agent

| Agent | Passive Read-Only Source |
| :--- | :--- |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` |
| **Codex CLI / Desktop** | `~/.codex/sessions` & `archived_sessions` (`.jsonl` / `.jsonl.zst`) |
| **Antigravity IDE & CLI** | `~/.gemini/antigravity*/conversations/*.db` (read-only SQLite + Protobuf) |
| **OpenCode** | `~/.local/share/opencode/opencode*.db` & legacy JSON |
| **DeepSeek Harness (DSH)** | `~/.dsh/sessions/**/session*.jsonl(.zstd)` (multi-frame RFC 8878 Zstd) |
| **Gemini CLI** | `~/.gemini/tmp/**/chats/*.{json,jsonl}` |
| **Copilot CLI** | `~/.copilot/otel/*.jsonl` & `session-store.db` |
| **Cline / Roo Code / Kilo Code** | VS Code / Cursor `globalStorage/*/tasks/*/ui_messages.json` |
| **Kimi / Qwen / Pi / Oh My Pi / Hermes / OpenClaw** | Respective local session `.jsonl` / SQLite stores |
| **Cursor (Safe Offline Import)** | Manual CSV export placed into `<config>/imports/cursor/*.csv` |

---

## Quick Start / 快速开始

**Prerequisites**: Node.js `>= 22.15` (Node 24 recommended; zero native binary builds required).

```bash
git clone https://github.com/Rui-0221/tokpulse.git
cd tokpulse

pnpm install   # or: npm install
pnpm run build # or: npm run build

# Start local web dashboard at http://127.0.0.1:4790
pnpm start     # or: npm start
```

### Windows One-Click Desktop Icon / Windows 桌面一键启动图标

```powershell
# Creates a "TokPulse" shortcut on your Desktop with custom icon & silent no-console launch
pnpm run shortcut:win
```

双击桌面 **`TokPulse`** 图标即可无黑框后台启动并在浏览器自动打开 `http://127.0.0.1:4790`。如需停止后台本地服务，可运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File launcher\stop-tokpulse.ps1
```

---

## 时间口径与会话标题

- **1D** 覆盖服务所在时区的今日 00:00:00 至本次查询时刻，包含两端。环比使用昨天零点至昨天相同钟点。按本地钟点分成 00 至 23 共 24 格，空小时补零，缺失命中率显示为 N/A。夏令时跳过的小时保持空白，重复的同一小时合并，所有调用只计一次。点击时间说明可展开净节省、复用和活跃数量差值。
- **7D、30D、90D** 包含今天及前 N−1 个本地自然日，按日分桶，环比基准为紧邻的前 N 个自然日。**ALL** 没有环比。显式 `--since`、`--until` 优先，首尾同日时按小时展示，已结束的单日使用完整自然日比较。零分母和无上一周期数据不计算百分比。
- 趋势、行内微曲线和模型详情使用同一分桶口径。1D 热力图展示所选 Agent 的 24 个时段，其余范围保留按 Agent 筛选的近一年背景热力图。ALL 主图最多展示最近 90 个活跃日，行内曲线展示末 14 个自然日。点按图表或用左右方向键查看明细。窄屏可通过下拉菜单排序。CSV 导出当前搜索和排序结果。
- 重点会话按 Agent 与原始会话 ID 共同识别。最近活跃与最高成本各取当前范围前 15 条。点击标题可展开完整的清洗后短标题及原 ID。项目来自本地工作目录或项目元数据，未提供时显示“未指定项目”。无有效标题时显示 ID。
- Claude 优先手工命名、AI 标题和摘要。Codex 使用 `session_index.jsonl` 的 `thread_name`、会话元数据、具名子任务或首条用户任务。Antigravity IDE/CLI 仅读本地数据库的子任务标题或首条有效用户步骤。OpenCode 读取 `session.title`，DSH 支持 `session/title`。Gemini、Copilot、Cline 家族等在本地格式允许时读取标题或任务。
- 只保留最多 72 个 Unicode 码点的清洗结果，过滤控制字符、常见系统块、工具内容和疑似凭据。短摘要仍可能包含私人信息，请谨慎分享 JSON、截图和扫描缓存。缓存版本 6 按文件保存用量元数据和精简标题，不写入对话正文或原始事件。使用 `--no-cache` 可跳过磁盘扫描缓存，界面仍会显示标题。
- SQLite 只读且不等待写入者。无活动 WAL 时使用 immutable，有 WAL 时使用现有共享内存读取快照，缺少配套 SHM 时跳过并在下次重扫重试。日志追加后点击「重扫」更新数据。普通 Claude、Codex、DSH 日志按块读取，单行上限 16 MiB，Zstd 压缩输入上限 192 MiB、解压上限 256 MiB。残缺尾帧只使用之前成功解码的内容。
- 金额为离线估算。正数实报成本优先，其次为本地 `pricing-overrides.json`、手动更新的公开缓存和内置价格。可用 `in128k`、`out128k`、`cr128k`、`cw128k`、`cw1h128k` 等每 Token 美元费率配置 100k、128k、200k、256k、272k 档。总输入严格超过阈值时整单升档。没有可靠价格的调用仍计入 Token，并标为未定价。

### 本地 API

`GET /api/dashboard?days=1`、`POST /api/refresh?days=1` 和 `GET /api/model?days=1&key=…` 接受相同的 `clients`、`groupBy`、`since`、`until`。模型请求使用明细行的 URL 编码 `key`，可带最近一次同筛选的 `asOf=generatedAt` 复用快照。天数范围 1–3650，兼容 `1D` 和 `all`，非法筛选返回 HTTP 400。查询时点记录在 `generatedAt`。小时桶同时给出 `date` 和 `hour`，由 `filters.granularity` 指明粒度。会话包含 `sessionId`、可选 `sessionTitle` 与 `workspaceLabel`。

## CLI Commands / 命令行用法

```bash
# 今日分时统计，模型 JSON 包含 KPI、环比和重点会话
pnpm run models --days 1 --json
pnpm run daily --days 1
pnpm run models --days 1D --client codex --group-by workspace,model

# Agent x Model breakdown (default: last 30 days)
pnpm run models

# All-time breakdown by Agent x Provider x Model or Workspace x Model
node --no-warnings=ExperimentalWarning dist/server/cli.js models --days all --group-by client,provider,model
node --no-warnings=ExperimentalWarning dist/server/cli.js models --days 30 --group-by workspace,model
node --no-warnings=ExperimentalWarning dist/server/cli.js models --client claude,codex,antigravity

# Daily cadence table
pnpm run daily

# Discovered local sources & deduplication diagnostics
pnpm run sources

# Verifiable zero-risk architecture manifest (JSON)
pnpm run audit-privacy

# Optional opt-in refresh of public LiteLLM pricing JSON (zero credentials)
node --no-warnings=ExperimentalWarning dist/server/cli.js refresh-pricing
```

---

## Development & Verification / 开发与测试

```bash
pnpm run typecheck
pnpm test
pnpm run build
```

## License

[MIT](./LICENSE) © 2026 Rui-0221
