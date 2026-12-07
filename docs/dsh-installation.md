# Windows 安装到现有 DSH

安装入口会安装 Hub 的 Python 依赖、初始化或复用数据目录、启动或复用本机 Hub 服务、验证当前身份、向指定的现有 DSH profile 安装插件，并保存连接设置。

## 使用

解压 `agent-team-hub-<版本>-windows-dsh.zip` 后，在项目目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-dsh.ps1 -DshPath "C:\path\to\dsh.cmd" -Profile web
```

路径仅示例，应使用当前实际 DSH 启动器。省略 DshPath 时使用当前 PATH 解析到的 dsh.cmd。曾安装过多个 DSH 的电脑建议填写绝对路径。DSH_HOME 按参数、当前环境变量、用户目录下 .dsh 的顺序确定；目标 profiles/web/package.json 必须已存在。

可用参数：

| 参数 | 用途 |
|---|---|
| DshPath | 指定已经安装的 DSH 启动器 |
| Profile | 已存在的 profile，默认 web；DshProfile 是同义参数名 |
| DshHome | 明确指定现有 DSH_HOME |
| DataDir | Hub 数据目录，默认项目下 .teamhub |
| Port | 本机端口，默认 8765 |
| Python | 用于创建虚拟环境的 Python 命令或完整路径 |
| Token | 连接已有正式数据目录时提供现有成员令牌；也可使用 TEAMHUB_TOKEN 环境变量 |
| Demo | 显式使用演示身份和独立 .teamhub-demo 目录 |
| CheckPackage | 安装前检查解包后的插件、Web 文件和 `RELEASE.json` 校验值，输出 JSON 结果 |

脚本根据插件 manifest 检查 DSH 版本，并要求 Node.js 24.9+、Python 3.11+ 与 pnpm。依赖不满足时会给出具体错误；不会升级现有 DSH。DSH 0.2.2-rc.4 及以上还会在安装和 profile 启动时独立校验 `engines.dsh`，未声明当前版本的旧插件包会被拒绝；此时应改用包含目标版本的插件包，而不是用 `allow-version` 绕过检查。

## 从源码构建 Windows 安装包

在仓库根目录执行以下命令。CLI 和 DSH 插件的 npm 包在临时目录构建。

```powershell
npm.cmd --prefix web ci
npm.cmd --prefix web run build
$version = (Get-Content -Raw packages/dsh-plugin/package.json | ConvertFrom-Json).version
$releaseDir = "dist/windows-dsh-$version"
python scripts/package_node.py --output $releaseDir
python scripts/package_release.py --dsh-plugin "$releaseDir/dsh-team-hub-$version.tgz" --output "$releaseDir/agent-team-hub-$version-windows-dsh.zip"
```

打包时核对插件清单、入口代码和内置 SDK 与当前源码一致，将插件放到安装器读取的位置。安装开始前，脚本根据 `RELEASE.json` 校验插件及 Web 资源的 SHA-256。省略 `--dsh-plugin` 会生成源码 ZIP。

CI 解包运行安装器的 `-CheckPackage` 检查，并从实际 npm 包运行 CLI、Windows 执行器和 DSH 对账测试。发行 wheel 的验证会用独立 v2 样本检查数据库升级。

## 保存与验证

正式工作空间首次初始化生成的令牌保存在数据目录的 install-connection.json。重复执行会复用同一身份；已有数据目录缺少可用令牌时需提供当前令牌，不重置用户。

插件连接配置写入 DSH_HOME/.env 的 TEAMHUB_URL、TEAMHUB_TOKEN，仅这两个键会更新。其余配置内容保留，原文件另存备份。当前安装进程也设置相同变量以便验证；后续启动时已有进程环境变量或项目目录 .env 的同名值仍可能覆盖 DSH_HOME/.env。

完成后检查数据目录里的 install-report.json。报告包括路径、版本、profile、服务状态和配置检查结果，不包含令牌。脚本不会终止已有 DSH 进程；在适当时机重启同一 profile 后，在 DSH 调用 teamhub_status 完成运行时工具验证。

Hub 服务在后台运行，日志位于数据目录的 logs/。重启电脑后可再次运行本安装入口，或运行原来的 scripts/start.ps1 启动同一数据目录。

## 当前验证范围

CI 在 Windows 上从源码构建并解包安装 ZIP，通过 PowerShell 入口检查插件与 Web 资源，并加载解包后的工具定义。安装报告中的 `release_verified` 表示发行文件校验通过，`config_verified` 表示 DSH 配置合成通过。运行时验证在宿主中调用 `teamhub_status` 完成。0.6.0 已在 Windows 的临时 DSH 0.2.2-rc.5 profile 复验安装、配置合成、27 个工具注册、普通事项命令、页面插件状态路由及演示浏览器流程；详见 [DSH 安装验证](dsh-installation-verification.md)。

## 子 Agent 模型选择

如果 `subagent-model-selection-settings` 在 rc.3 启动时被停用，且 profile 安装了 `@deepseek-ai/dsh-subagent-claude-code@0.2.2-rc.1`，旧包携带的 `dsh-tool-subagent` 可能覆盖宿主捆绑的版本。在该 profile 的 `pnpm-workspace.yaml` 中加入这条规则，让每个 DSH 宿主加载随附的子 Agent 工具。[DSH 官方包清单](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.3/apps/cli/package.json) · [pnpm overrides 文档](https://pnpm.io/settings/dependency-resolution#overrides)

```yaml
overrides:
  '@deepseek-ai/dsh-subagent-claude-code@0.2.2-rc.1>@deepseek-ai/dsh-tool-subagent': '-'
```

备份 profile 后，在其目录内执行 `pnpm install --no-frozen-lockfile` 更新锁文件和已安装的依赖。
