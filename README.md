# Agent Team Hub

**简体中文** | [English](README.en.md)

面向 DSH 和其他 Agent Harness 的跨组协作台账与共享工具库。首版将事项责任、版本化交付、人工验收、Agent 执行记录和共享能力包放进一个可自托管的工作空间。

> 当前源码候选版本：Hub、CLI、客户端和 DSH 工具插件均为 0.6.0。支持并行流水线、跨步骤回退和显式启用的自动执行。DSH 看板与 Superagent 是可选适配器；其他宿主可通过通用协议接入。

## 一眼看懂 Team Hub

[![Agent Team Hub 协作总览：发起团队通过 Hub 向接收团队发起事项，经接单、处理、交付和具名验收完成协作；并行流水线在所有前置步骤通过后汇合](docs/images/readme-overview.zh-CN.svg)](docs/images/readme-overview.zh-CN.svg)

从上方的**发起团队、Hub、接收团队**读起，再看下方的交付验收主线、并行流水线与共享能力。

[放大查看](docs/images/readme-overview.zh-CN.svg) · [能力与接入边界图](docs/images/agent-team-hub-overview.svg) · [架构说明](docs/architecture.md)

## 现在可以做什么

- 跨团队发起、接单、开工、记录进展与阻塞、请求转交、取消。
- 用明确的验收条件、交付物版本和具名验收人完成交付闭环；新交付替换旧待验收版本。
- 创建、发布流水线模板和跨组任务；无依赖步骤并行执行，汇合步骤等待所有前置交付通过验收。
- 流水线支持退回重做、跨步骤回退、拒收后重新指派、暂停／恢复与取消；每轮固定上下文，旧轮次不能提交或验收新交付。
- 在已启用 Hub 接入的 DSH 看板中双向操作关联事项：Hub 状态对账到卡片，接单、进展、交付和审核通过带身份的明确命令提交给 Hub；本地内容和 Superagent 工单状态各自保留。
- 按成员和流水线显式启用 Agent 自动派发，可选择 Superagent 或本机 Codex、Claude Code、OpenCode V2 执行器；运行成功仍需提交交付和具名验收。
- 使用通用协议接入其他看板或执行器；可选进程内 Node 接口或跨语言 JSON-RPC stdio，并按真实能力声明启动、状态查询、取消和恢复。
- 维护事项依赖，避免循环；前置事项验收通过后才允许开始。
- 分别记录本地待办绑定和 Agent Run。Run 成功只更新执行证据，业务事项仍需交付与验收。
- 发布六种能力类型的元数据及不可变文本版本包；下载 Skill/脚本、维护团队固定版本工具集。
- 通过中文 Web、CLI、HTTP API、标准 MCP stdio 及 DSH 工具插件访问相同数据。
- 不安装 DSH，也能通过 MCP 完成接单、交付材料上传与读取、具名验收、工具版本发布及团队工具集管理。
- 将共享 Skill 固定版本安装到 Claude Code、Codex 或 OpenCode 的项目发现目录；通过通用 CLI 安装并显式运行共享脚本。
- 使用 SQLite 单实例服务，提供幂等写入、版本冲突检测、事件游标与数据库/附件备份。

本项目不内置模型账户或远程执行集群；自动派发默认关闭。上述执行器在启动前将固定版本的内置文件安装到每次派发独立的工作区目录并校验内容；没有文件或校验失败时不会启动。OpenCode 可原生发现其中的 Skill，其他能力包不会因此自动注册为 MCP、插件或应用。Windows CLI 的停止确认会核查受监管的进程组；支持停止状态接口的 Superagent 可确认 DSH 管理的执行资源退出，旧版和无法核实的运行仍需人工核对。

流水线操作与接口示例见 [流水线说明](docs/pipeline-workflows.md)。

## 能力边界与接入方式

Hub 保存跨团队协作的业务事实；成员通过不同入口访问同一服务，本机看板和执行器通过可选适配器接入。

- **Hub 负责协作规则和记录**：管理事项、流水线、交付与验收，保存执行证据及共享能力版本；业务操作由成员身份和当前状态约束。
- **执行依赖成员的实际环境**：Hub 不提供模型账户或远程执行集群。自动派发默认关闭，需为成员和流程显式启用；启动、取消和恢复等能力取决于适配器及实际宿主。取消请求不等于已经停止。
- **能力发布不等于自动运行**：目录可发布多种能力，但安装和使用方式因类型与宿主而异；内置执行器启动前会安装并校验固定版本。OpenCode 可发现其中的 Skill，其他能力包不会因此自动注册为 MCP、插件或应用。
- **部署面向互信团队**：数据保存在单实例 SQLite 和附件目录中，成员使用令牌访问；当前不提供 SSO 或细粒度项目可见性。不同宿主及版本需要分别验证，详见[通用接入协议](docs/adapter-protocol-v1.md)和[宿主验证记录](docs/harness-host-verification.md)。

## 典型协作流程

例如，A、B 两个步骤没有前置依赖，可以并行；C 依赖 A、B 的交付均通过验收后才激活。

普通协作事项不需要流水线模板，也遵循接单、处理、交付、验收的闭环。处理中可以人工完成，也可以显式启动 Agent；**Run 成功只是执行证据，不会自动提交交付或通过验收**。流水线步骤的处理人和验收人必须使用不同账号，通过 MCP 验收时仍需在宿主侧安排人工确认。

管理员可在“连接设置 → 协作项目”新建项目并选择“自由协作”或“组内协作”。组内项目的普通事项和新流水线只能指派给发起人的团队；自由协作可选择任意团队。修改类型不会重写历史事项或已创建流水线的角色绑定，但会约束后续重新指派和转交。

发起事项时可以选择接收团队中的执行人；指定后该事项会出现在对方的“我的工作”，由其接收或填写原因退回。接收前责任仍在发起团队；未指定执行人时仍由接收团队接单并分配。退回后发起方可以重新指派。创建时可上传附件、粘贴截图或添加 HTTP(S) 链接，原材料在事项详情中可供参与者查看；每个附件最大 20 MiB。

验收退回会产生新的步骤轮次；需要重新安排时也可以拒收后重新指派，或跨步骤回退并重做受影响的后续步骤。流程还支持暂停、恢复和取消，详见[流水线说明](docs/pipeline-workflows.md)。

模板编辑器可以为每个步骤选择跟随承接团队工具集，或固定共享工具的具体版本；选择固定版本但未添加工具表示该步骤不使用团队工具集。

## 五分钟启动

需要 Python 3.11+。从源代码构建界面及使用 CLI 需要 Node.js 22+。DSH 插件要求 Node.js 24.9+，支持 `0.2.2-rc.1` 至 `0.2.2-rc.5`。当前工具插件已在 Windows 的 rc.1、rc.3 和 rc.5 隔离环境中验证。源码交付包含预构建界面时，启动服务可跳过 Node 构建。

先获取源码并进入项目目录：

```bash
git clone https://github.com/vHao11/agent-team-hub.git
cd agent-team-hub
```

### 使用其他 Agent Harness

使用团队已有 Hub，或通过下文启动一个独立服务；不需要 DSH。安装项目的 `[mcp]` extra 后，生成目标宿主配置：

```powershell
$env:TEAMHUB_TOKEN = "<当前成员令牌>"
.venv\Scripts\python.exe -m teamhub.harness_config --harness claude-code --url http://127.0.0.1:8765 --output teamhub-mcp.fragment.json
```

`--harness` 支持 `claude-code`、`codex`、`opencode`（V2）、`opencode-v1` 和 `generic`；Codex 输出 TOML，其他输出各自的 JSON。将片段合入宿主配置；已有文件不会被生成器覆盖。配置不包含实际令牌值，桌面或通用客户端可改用 `--connection-file`。

连接后调用 `hub_context` 验证身份，再使用台账与共享工具。完整配置、Skill 安装和一条跨宿主业务流程见 [跨 Harness 接入](docs/cross-harness.md)，实际客户端验证范围见 [宿主验证记录](docs/harness-host-verification.md)。

### 安装到现有 DSH（Windows）

解压 `agent-team-hub-<版本>-windows-dsh.zip` 后，在项目根目录运行，DshPath 换为本机当前使用的 DSH 启动器：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-dsh.ps1 -DshPath "C:\path\to\dsh.cmd" -Profile web
```

安装器检查现有版本和 profile，安装项目依赖，启动本机 Hub，验证身份，安装插件并保存连接配置。它会复用已有工作空间；不会重建现有 profile 或升级 DSH。完成后重启同一 DSH profile，再调用 `teamhub_status`。

需要 Python 3.11+、Node.js 24.9+ 和现有 DSH 插件管理所用的 pnpm。参数与重复执行说明见 [Windows DSH 安装](docs/dsh-installation.md)。Windows 隔离 profile 的真实宿主与看板跨组流程已验证；已有正式 profile 仍需单独升级与验收。

### Windows PowerShell

```powershell
Set-Location -LiteralPath '<项目所在目录>'
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1 -Demo
```

访问 **http://127.0.0.1:8765**。演示空间包含交易、清算、质量保障三个团队、六个协作事项和三个示例能力。顶部会持续标记演示模式，可以在连接设置里切换演示身份走完整个流程。

演示服务启动后，在仓库根目录另开终端运行以下命令。清算组的本地示例执行器会生成报告，QA 演示账号会打开附件并退回，再打开补齐证据的第二轮报告并验收。整条流程使用样例日志，无需模型密钥。

```bash
node examples/cross-team-rework.mjs
```

命令输出事项编号和两轮报告路径。在 Web 中切换为「许安」，按该编号打开事项的「交付与验收」即可对照两次报告和退回原文。[演示说明](docs/pipeline-workflows.md#跨组联调演示)

创建独立的正式空间：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1 -DataDir .\.teamhub
```

首次启动会在终端输出管理员令牌。将令牌粘贴到页面连接设置中；由管理员创建团队和成员，成员使用各自令牌连接。演示与正式目录不能混用。

### Linux / macOS

```bash
bash scripts/start.sh --demo
# 正式空间：bash scripts/start.sh --data-dir .teamhub
```

脚本按 `constraints-tested.txt` 安装本次已验证的 Python 直接依赖版本；仅在不存在 web/dist 时安装前端依赖并构建。修改前端源码后需主动重新执行 `cd web && npm ci && npm run build`。

### 手动安装

```bash
python -m venv .venv
# Windows: .venv\Scripts\Activate.ps1
# Linux/macOS: source .venv/bin/activate
python -m pip install -e '.[mcp,dev]'
cd web
npm ci
npm run build
cd ..
python -m teamhub serve --demo --port 8765
```

首次正式初始化：

```bash
python -m teamhub init --data-dir .teamhub --name '管理员' --team-name '交易研发组'
python -m teamhub serve --data-dir .teamhub
```

开发时可在第二个终端运行 `cd web && npm run dev`，Vite 会把 `/api` 代理到 8765。

## 接入 DSH 与其他 Harness

通用客户端快速接入见 [跨 Harness 接入](docs/cross-harness.md)，适配器协议、能力发现与示例见 [通用接入协议 v1](docs/adapter-protocol-v1.md)；具体包安装与 DSH 加载见 [packages/INTEGRATION.md](packages/INTEGRATION.md)。

```bash
# CLI: 先设置 TEAMHUB_URL 和 TEAMHUB_TOKEN
node packages/cli/bin/teamhub.mjs --help

# 官方 Python MCP SDK 提供 stdio 工具，同样使用上面的环境变量
python -m teamhub.mcp_server
```

`packages/dsh-plugin` 注册真实 DSH 工具，调用共享 API。启用兼容的 `dsh-todo-kanban` 服务后，可关联并自动同步流水线；也可显式配置其他看板和执行器适配器。可选 Superagent 适配器有固定目录和停止确认限制，详见 [协议说明](docs/adapter-protocol-v1.md)。已有环境的备份、升级和回滚见 [升级说明](docs/adapter-upgrade.md)。

HTTP API 交互文档：**http://127.0.0.1:8765/docs**。所有业务读取和写入都使用 Bearer 身份令牌；健康检查和显式演示身份入口除外。动态事项操作的请求结构见 [实现契约](docs/implementation-contract.md)。

旧 `distributions/` 和 `dist/` 中的历史构建不代表当前源码。发行候选需从当前源码重新构建并验证；源码包的 `RELEASE.json` 记录提交和工作区是否有未提交改动。

## 业务规则

事项状态：`open → accepted → active → review → done`，可在未结束时取消。阻塞独立记录，不替代业务状态。请求发出后仍由原团队负责，接单或接受转交才改变责任归属。

每次写入携带稳定的 `operation_id`，事项变更还携带 `expected_version`。同一次网络重试复用原编号，内容发生变化时创建新编号。旧事项版本返回 409；同操作编号换内容也返回 409。

交付冻结当前 `spec_revision`。验收只针对当前交付和当前验收条件；修改条件或提交新交付后，旧交付不能被误验收。只有具名验收人可以通过或退回，管理员身份本身不获得代验权限。

流水线步骤沿用上述事项、交付和验收规则，并要求处理人与验收人为不同账号。流程步骤写入还需要当前轮次 ID 和流程 generation；退回后生成新轮次，通过验收才创建下一步骤事项。账号隔离不能单独证明由真人完成操作，使用 MCP 的验收操作应在宿主侧安排人工确认。

Run 记录包含 `dispatch_id`、客户端实例、输入快照、能力固定版本、事件序号。未知结果仍占用执行位置；重复点击或另一台机器不能并行启动同一事项。取消只是请求停止，需执行方确认；运行结果不自动关闭事项。事件同步不会触发执行。

## 数据与备份

每个服务只使用一个数据目录：`teamhub.db` 与 `artifacts/`。不同客户端通过 HTTP 访问同一个服务，不共享网络磁盘上的 SQLite 文件。正式团队部署时在内网主机运行服务并配置 HTTPS 反向代理；首版默认仅监听本机。

```bash
python -m teamhub backup --data-dir .teamhub --output backups/teamhub-2026-11-12.zip
```

备份使用 SQLite 在线快照，并复制该快照引用的不可变附件。恢复时停止服务，将备份解压到一个新目录，然后通过 `--data-dir` 启动。备份包含身份和操作回执，应与原数据目录同等保管。

启动当前源码会在事务中将数据库结构从 v1 或 v2 升级到 v3。旧项目默认为自由协作，旧事项的原材料为空；旧附件不会补算哈希。升级前请用上述命令保存独立备份；如需回退到旧程序，请停止服务并恢复升级前备份到新目录。

成员身份表保存令牌摘要；创建成员的幂等回执会保留首次分发结果。普通 bootstrap、列表、事件不返回令牌。尚未实现 SSO、细粒度项目可见性和成员令牌轮换；此版定位为一个互信团队工作空间。

## 项目结构

| 路径 | 内容 |
|---|---|
| `server/teamhub/` | FastAPI、SQLite 事务、领域规则、MCP stdio、宿主配置生成 |
| `web/` | React、TypeScript、Vite 中文工作台 |
| `packages/client/` | 无框架 Node HTTP 客户端、本地桥接和能力安装 |
| `packages/cli/` | 跨 Harness 命令行入口 |
| `packages/dsh-plugin/` | DSH bundle、工具注册、扩展适配器 |
| `examples/` | 可安装 Skill 和可运行脚本 |
| `tests/` | 基于真实 HTTP 与 SQLite 的行为测试 |
| `docs/` | 架构、契约、Windows 启动、验收与接入差距 |

## 验证和贡献

```bash
python -m pip install -e '.[mcp,dev]'
python -m pytest
cd web
npm ci
npm run build
npx playwright install chromium
npm run test:ui:workflows
npm run test:ui:items
npm run test:ui:catalog
```

浏览器测试使用独立演示数据库；默认使用 Playwright 安装的 Chromium。可用 `TEAMHUB_TEST_PYTHON` 指定项目 Python，或用 `TEAMHUB_CHROME` 指定已有 Chrome。Linux 首次安装浏览器依赖可使用 `npx playwright install --with-deps chromium`。

接入层测试命令见 `packages/INTEGRATION.md`。验证记录见 [docs/acceptance.md](docs/acceptance.md)。

这是独立实现，未复制 HajimiWorkbench 或 dsh-task-ledger 源码，也未修改现有 Superagent 子模块。已核对本机看板接口并实现可选关联；Superagent 执行适配器基于已核对的管理接口，实际派发与停止确认的验证范围见 [协议说明](docs/adapter-protocol-v1.md)。

“其他 harness 可接入”指通过通用业务接口使用台账、流水线、交付验收与能力库，也可以实现本机看板或执行器适配器。自动控制具体宿主仍需实现并验证该宿主的真实适配器。历史验收记录中的正式 Hub 为 0.5.0、DSH 工具插件为 0.5.1；0.6.0 候选的目标环境升级和验收应单独进行。

开源许可证：**MIT**。完整实施范围与后续接入事项见 [架构说明](docs/architecture.md) 和 [接入差距](docs/integration-gaps.md)。
