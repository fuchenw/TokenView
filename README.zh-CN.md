# TokenView

零依赖的本地 Coding Agent Token 用量、缓存效率与速度分析面板。

[English](./README.md) · Apache-2.0 · Python 3.10+ · 零第三方依赖

## 快速开始

```bash
git clone https://github.com/fuchenw/TokenView.git
cd TokenView
python3 -m tokenview          # http://127.0.0.1:8787
```

```bash
python3 -m tokenview --demo   # 使用合成数据试用（不读取本机日志）
pip install . && tokenview    # 或直接安装为命令行工具
```

### 本分支的 Windows 启动方式与统计口径

在仓库目录运行 `./start-tokenview.ps1`，访问 [本机面板](http://127.0.0.1:8787/)。
脚本依次查找项目虚拟环境、Codex 自带 Python 和系统 Python。Python 3.14 起可直接读取
`.jsonl.zst`，旧版可使用同一解释器执行 `python -m pip install --target .venv/packages zstandard`。

- **额度快照**使用最近一次 Codex 日志里的额度百分比，过期后等待下一条记录。周起点按重置时间回推 168 小时，左闭右开。Token 仅汇总本机 Codex，包含缓存，独立于页面筛选。切换账号时，本机用量可能混合多个账号。
- **AGY 额度**可选。Windows 启动脚本检测到 Google 签名的 `.venv/agy.exe` 时启用，也可用 `python -m tokenview --agy-cli /path/to/agy` 指定可信的官方 CLI。点击「联网刷新 AGY」才会运行 [agy usage --json](https://antigravity.google/docs/cli/commands/usage/)，使用 CLI 当前登录账号查询模型组的剩余比例和重置时间。每 30 秒最多一次。查询失败保留上次快照，切换账号后请刷新。仅限本机服务，演示和只读模式禁用。
- **压缩日志**按文件解压。Codex 会话表中用量为零的 Guardian 子会话暂缓统计，出现独立用量后再导入。计数回退时以输入和输出合计的历史最高值计算增量。
- **模型标识**可筛选 AGY 生成记录和原始模型名的差异。仅凭名称差异无法验证服务端路由。
- **AGY 回退重发**采用[上游 PR #3](https://github.com/Fei2411/TokenView/pull/3) 的修复及测试，保留重复步骤编号的调用。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/screenshots/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/screenshots/overview-light.png" />
    <img alt="TokenView 总览界面（模拟数据）" src="./docs/screenshots/overview-light.png" width="100%" />
  </picture>
</p>

<details>
<summary>更多界面（缓存效率 · 模型单价与后端指纹）</summary>
<br />
<p align="center">
  <img alt="TokenView 缓存效率" src="./docs/screenshots/cache-light.png" width="100%" />
</p>
<p align="center">
  <img alt="TokenView 模型单价与后端指纹" src="./docs/screenshots/models-light.png" width="100%" />
</p>
</details>

## 支持的数据源（23）

- **CLI 与桌面端**：Claude Code、Codex、Antigravity、Gemini CLI、Qwen Code、Kimi Code、Devin、DS Bot、Pi、OMP、Amp、Factory Droid、OpenCode、OpenClaw、Copilot CLI、Mistral Vibe、Goose、Hermes
- **IDE 与扩展**：Cursor、GrokBot、Cline、Roo Code、Kilo Code

<details>
<summary>查看自动扫描路径与环境变量覆盖</summary>

| Agent | 默认路径 | 环境变量覆盖 |
| --- | --- | --- |
| Claude Code | `~/.claude/projects`、`$XDG_CONFIG_HOME/claude/projects` | `CLAUDE_CONFIG_DIR`、`TOKENVIEW_CLAUDE_DIR` |
| Codex | `~/.codex/sessions`、`archived_sessions`（`.jsonl` / `.zst`） | `CODEX_HOME`、`TOKENVIEW_CODEX_DIR` |
| Antigravity | `~/.gemini/antigravity/brain`、`~/.gemini/antigravity-cli/brain`、T3 ACP | `TOKENVIEW_ANTIGRAVITY_DIRS`、`T3_USERDATA_DIR` |
| Gemini CLI | `~/.gemini/tmp/*/chats/session-*.json(l)` | `GEMINI_CLI_HOME`、`TOKENVIEW_GEMINI_DIR` |
| Qwen Code | `~/.qwen/tmp/*/chats/session-*.json(l)` | `QWEN_CODE_HOME`、`TOKENVIEW_QWEN_DIR` |
| Kimi Code | `~/.kimi-code/sessions/**/wire.jsonl`、`~/.kimi/sessions/**/wire.jsonl` | `KIMI_CODE_HOME`、`TOKENVIEW_KIMI_DIRS` |
| Devin | `$XDG_DATA_HOME/devin/cli/sessions.db`（兼容 Windows AppData） | `TOKENVIEW_DEVIN_DB` |
| DS Bot | `~/.dsbot/data/bot/usage.sqlite`、`~/Agent/dsbot/data/bot/usage.sqlite` | `TOKENVIEW_DSBOT_DB` |
| Pi | `~/.pi/agent/sessions/**/*.jsonl` | `PI_CODING_AGENT_SESSION_DIR`、`PI_CODING_AGENT_DIR`、`TOKENVIEW_PI_DIR` |
| OMP | `~/.omp/agent/sessions/**/*.jsonl` | `OMP_CODING_AGENT_SESSION_DIR`、`OMP_CODING_AGENT_DIR`、`TOKENVIEW_OMP_DIR` |
| Amp | `$XDG_DATA_HOME/amp/threads/*.json` | `AMP_DATA_DIR`、`TOKENVIEW_AMP_DIRS` |
| Factory Droid | `~/.factory/sessions/**/<uuid>.jsonl` 与 `.settings.json` | `FACTORY_HOME`、`TOKENVIEW_DROID_DIRS` |
| OpenCode | `$XDG_DATA_HOME/opencode/opencode.db` / `storage/message/` | `OPENCODE_DATA_DIR`、`TOKENVIEW_OPENCODE_DB` |
| OpenClaw | `~/.openclaw/agents/*/sessions/*.jsonl` | `OPENCLAW_STATE_DIR`、`OPENCLAW_HOME`、`TOKENVIEW_OPENCLAW_DIRS` |
| Copilot CLI | `~/.copilot/session-state/*/events.jsonl` | `COPILOT_HOME`、`TOKENVIEW_COPILOT_DIRS` |
| Cline / Roo / Kilo | VS Code 及衍生编辑器 `globalStorage/*/tasks` | `TOKENVIEW_CLINE_DIRS`、`TOKENVIEW_ROO_DIRS`、`TOKENVIEW_KILO_DIRS` |
| Mistral Vibe | `~/.vibe/logs/session/*/meta.json` | `VIBE_HOME`、`TOKENVIEW_VIBE_DIRS` |
| Goose | `$XDG_DATA_HOME/goose/sessions/sessions.db` | `GOOSE_PATH_ROOT`、`TOKENVIEW_GOOSE_DB` |
| Hermes | `~/.hermes/state.db`、`~/.hermes/profiles/*/state.db` | `HERMES_HOME`、`TOKENVIEW_HERMES_DB` |
| Cursor / GrokBot | `~/.t3/userdata/usage-cursor-account-cache-v2.json` | `TOKENVIEW_CURSOR_CACHE`、`T3_USERDATA_DIR` |

</details>

## 核心特点

- **零依赖** — 纯 Python 标准库 + 原生 ES Module，无需构建、无外部 CDN。
- **纯本地只读** — 默认仅绑定 `127.0.0.1`，缓存写入本地 `./data`（SQLite WAL），内置 `Host`/`Origin` 防护。
- **精准缓存与成本** — 拆分未缓存输入、5m/1h 缓存写、缓存读与输出，支持在线热改单价。
- **速度与模型指纹** — 统计纯吐字速度（`tok/s`）与 TTFT，识别服务端灰度/变体模型路由。
- **跨平台与双语** — 支持 macOS / Linux / Windows、自定义时区与日期区间、亮暗主题与中英切换。

## 常用参数

- `--host` / `--port` — 监听地址与端口（默认 `127.0.0.1:8787`）
- `--data-dir` / `TOKENVIEW_DATA_DIR` — 运行态缓存与本地覆盖配置目录（默认 `./data` 或 `~/.local/share/tokenview`）
- `--no-ingest` — 仅查询已有缓存库，不扫描本地日志
- `--demo` — 使用隔离的合成数据启动
- macOS 常驻服务：[contrib/launchd/com.tokenview.server.plist.example](./contrib/launchd/com.tokenview.server.plist.example)

## 测试与协议

```bash
python -m unittest discover -s tests -v
```

[CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [Apache-2.0](./LICENSE)
