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
- **纵深本地安全**：SQLite 强制 `readOnly: true` + `PRAGMA query_only = ON` + `busy_timeout = 1000`；Web 服务严格绑定 `127.0.0.1`，内置 `Host` 防 DNS 重绑定校验、路径穿越防护与 CSV 表格公式注入防护。

### 2. Accurate Multi-Agent Accounting / 严谨的计价与去重口径
- **整单长上下文阶梯计价**：按整单 `input + cacheRead + cacheWrite` 触发 Anthropic `>200k` / OpenAI `>272k` / Gemini `>200k` 阶梯费率，内置 **424 个模型**离线价目基准（冷启动离线开箱即用）。
- **精细缓存统计**：完整保留 Claude 5m + 1h 写缓存与流式分片合并、Codex `cache_write_input_tokens` 与跨 `.jsonl`/`.jsonl.zst`/`archived_sessions` 自动去重、DeepSeek Harness RFC 8878 多帧 Zstd 解码与分支 `seedLength` 防重算、Gemini headless 互斥防双算。
- **防碰撞与非传染聚合**：采用 JSON 元组分组键（兼容 Windows `C:\` 中文路径及 `qwen2.5:32b` 冒号标签）、`(client, sessionId)` 联合会话键、以及非传染性完整覆盖子集缓存口径。

### 3. Minimalist Dual-Palette Dashboard / 极简冷暖双色调仪表盘
- **冷色调**（晴空瓷白 / 石墨冰蓝）与 **暖色调**（晨光暖杏 / 炭火琥珀）顶部一键切换，且各自完整适配 **浅色 / 深色** 外观。
- 自定义渐变 SVG 节律趋势图（Token 堆叠 + 缓存命中率平滑曲线 / 成本 USD / 24h 节律）、缓存命中率渐变圆环、可排序响应式 `Agent × 模型` 明细表（带 14 天微曲线与原生弹窗下钻）、365 天全宽节律热力图与跨 Agent 重点会话追踪。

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

## CLI Commands / 命令行用法

```bash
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
