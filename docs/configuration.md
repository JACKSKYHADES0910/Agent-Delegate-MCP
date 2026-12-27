# 安装与订阅配置

## 统一安装

安装器要求 Node.js 22 或更高版本。发布包中的 Windows 入口是 [install.ps1](../install.ps1)，支持 PowerShell 5.1 及以上版本。

在希望授权给 Worker 读取的项目目录运行：

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

脚本执行以下固定流程：

1. 下载当前 Release 的源码 ZIP 和 `SHA256SUMS.txt`。
2. 比较 ZIP 的 SHA-256，摘要不一致立即停止。
3. 解压到系统临时目录，调用解压包内的 `setup.mjs install --mode auto`。
4. 安装成功后清理临时目录。

也可以用环境变量配置同一脚本：

| 环境变量 | 用途 |
| --- | --- |
| `AGENT_DELEGATE_MODE` | `auto`、`api`、`desktop` 或 `multi`。 |
| `AGENT_DELEGATE_PROJECT` | 传给安装器的项目绝对路径；省略时使用普通当前目录。 |
| `AGENT_DELEGATE_VERSION` | 指定 GitHub Release 标签；脚本默认内置当前版本。 |
| `AGENT_DELEGATE_AUTO_RULES` | 设为 `true` 时显式写入自动委派偏好规则。 |
| `AGENT_DELEGATE_ARCHIVE` / `AGENT_DELEGATE_CHECKSUM_FILE` | 仅供隔离测试使用本地 ZIP 与校验文件。 |

直接运行源码或已解压包时，统一 Node 入口为：

```powershell
node setup.mjs install --mode auto --project D:\Project\Example
```

## 自动探测与预设

`--mode auto` 只读探测，不在探测阶段写配置：

| 探测结果 | 生成的预设 | 默认订阅 |
| --- | --- | --- |
| Harness 登录与指定 API 环境变量都存在 | `multi` | `desktop` |
| 只有 Harness 登录 | `desktop` | `desktop` |
| 只有 API 环境变量 | `api` | `api` |
| 两者都没有 | 失败，零写入 | — |

默认 API 环境变量为 `DEEPSEEK_API_KEY`，可用 `--api-key-env NAME` 修改。API 预设使用 DeepSeek 官方基址 `https://api.deepseek.com` 和模型 `deepseek-flash`。

可选安装参数：

| 参数 | 含义 |
| --- | --- |
| `--mode auto|api|desktop|multi` | 选择自动或指定预设。 |
| `--project <dir>` | 加入允许读取的项目；可重复。 |
| `--default-project <dir>` | 指定带文件调用时默认的 project；必须在 `projects` 中。 |
| `--api-key-env <NAME>` | 自动生成 API 订阅时使用的环境变量名。 |
| `--auto-delegate` | 显式写入或更新带管理标记的自动委派规则。 |

有多个项目而只传一个 `--project` 时，该目录自动成为 `defaultProject`。已有配置文件不会被覆盖，后续请求的项目参数也会被保留的配置忽略。

高级用户仍可使用 `node setup.mjs init api` 和 `node setup.mjs init multi` 只生成配置文件，再运行 `node setup.mjs install`。`init` 不执行安装，也不发起模型请求。

## 隔离测试与正式写入

开发或测试安装器时，必须同时把两个目标指向临时目录：

```powershell
$env:CODEX_HOME = "D:\Temp\agent-delegate-test\codex"
$env:AGENT_DELEGATE_CONFIG = "D:\Temp\agent-delegate-test\config.json"
```

此时 `setup.mjs` 只读写临时 `config.toml`、临时运行目录和临时订阅配置。正式安装时不要设置这两个覆盖变量，脚本才会写入用户自己的 Codex 配置。

`setup.mjs install` 默认不修改全局协作规则，只注册 MCP。旧版已经由本工具管理的规则会在升级时更新名称。只有显式使用 `--auto-delegate` 才会为新安装添加自动委派偏好。

安装验证调用真实 stdio MCP 客户端，检查七个工具与默认订阅是否就绪，不发送模型请求。卸载使用 `node setup.mjs uninstall` 或 `Uninstall.cmd`，会移除托管的运行目录、注册块和规则块，保留订阅配置文件。

## 配置文件

默认配置路径为：

- Windows：`%USERPROFILE%\.agent-delegate\config.json`
- Linux / macOS：`~/.agent-delegate/config.json`

设置 `AGENT_DELEGATE_CONFIG` 可改用其他本地绝对路径。文件使用 UTF-8，可含 BOM。配置文件只保存环境变量名，不保存密钥；未知字段会被拒绝。

顶层字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `defaultProfile` | 是 | `profiles` 中的键；省略工具参数 `profile` 时使用。 |
| `profiles` | 是 | 至少一个命名订阅。 |

每个订阅公共字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | `harness`、`chat-completions` 或已注册适配器。 |
| `model` | 是 | 供应商模型 ID，最多 160 字符。 |
| `projects` | 否 | 本地绝对路径数组；默认为空，此时拒绝读取文件。 |
| `defaultProject` | 否 | 必须在 `projects` 中；带 `files` 且未传 `project` 时使用。 |

`harness` 独有字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `dshCmd` | 否 | 本地 `dsh.cmd` 绝对路径。自动安装会写入探测结果；省略时继续从 `PATH` 查找。 |

`chat-completions` 独有字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `baseUrl` | 是 | HTTPS 基址，或仅 `127.0.0.1` / `[::1]` 的 HTTP 基址。不能带账号、查询、片段或末尾 `/chat/completions`。 |
| `apiKeyEnv` | 是 | 大写环境变量名；服务端自动添加 Bearer 头。 |
| `maxTokens` | 否 | 1 至 32768；默认 `report` 为 8192，`draft` / `patch` 为 32768。 |

订阅名支持 Unicode 字母或数字开头，后续可有空格、点、下划线和连字符，最多 64 个字符。

## 多订阅示例

```json
{
  "defaultProfile": "deepseek-api",
  "profiles": {
    "deepseek-api": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-flash",
      "projects": ["D:\\Project\\Example"],
      "defaultProject": "D:\\Project\\Example"
    },
    "deepseek-pro": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-v4-pro",
      "maxTokens": 16384,
      "projects": ["D:\\Project\\Example"]
    },
    "kimi": {
      "type": "chat-completions",
      "baseUrl": "https://api.moonshot.cn/v1",
      "apiKeyEnv": "KIMI_API_KEY",
      "model": "kimi-k3.1-pro",
      "projects": []
    },
    "desktop": {
      "type": "harness",
      "model": "deepseek-flash",
      "dshCmd": "C:\\Applications\\DeepSeekHarness\\dsh.cmd",
      "projects": ["D:\\Project\\Example"]
    }
  }
}
```

DeepSeek 模型别名依据 2026-12-27 公开文档。Kimi 条目依据其公开基址与模型名编写，本项目没有使用真实 Kimi 密钥做线上验证，使用前应核对其当前参数、模型与额度。

## 项目授权

- 每个订阅独立配置 `projects`，切换订阅不会继承另一订阅的目录权限。
- 路径使用本地绝对路径，不接受 UNC 路径、磁盘根目录或用户主目录。
- 实际打开前会解析真实路径，文件必须仍位于授权项目中。
- 文件必须显式列出，不自动遍历目录。
- 同一项目或文件通过不同路径别名传入时，以规范化后的真实路径比较。

## 选择订阅与使用工作流

`agent_status` 返回订阅名和就绪状态。调用 `agent_delegate` 或 `agent_workflow_start` 时传入 `profile` 即可切换；省略时使用 `defaultProfile`。

当前不会在失败后自动切换订阅。`agent_revise` 与工作流都固定启动时的订阅、模型与输入快照。开发工作流的阶段、判定和失败回退见 [LLD](lld.md)。

## API 密钥传递

密钥由启动 MCP 进程的客户端环境提供。Codex 安装器会收集配置中所有 `apiKeyEnv` 并写入：

```toml
env_vars = ["DEEPSEEK_API_KEY", "KIMI_API_KEY"]
```

它只传递变量名，不写变量值。以后新增环境变量名时，重新运行 `node setup.mjs install` 刷新列表。Claude Code、Gemini CLI 的传递方式见 [clients.md](clients.md)。

## 常见错误

| 现象 | 检查 |
| --- | --- |
| `未检测到可用的 DeepSeek Harness 登录或环境变量` | 登录 Harness，或设置指定 API 环境变量后重新运行安装器；失败时不会写入文件。 |
| SHA-256 mismatch | Release ZIP 与校验文件不匹配，停止安装并重新下载。 |
| `默认订阅未就绪` | 检查 `dshCmd` 与登录状态，或 API 环境变量是否非空。 |
| `订阅不存在` | 名称区分大小写；先调用 `agent_status`。 |
| `当前阶段必须提交非空 artifact` | 按 `agent_workflow_step` 返回的阶段说明提交证据。 |
| `非通过判定必须提交 feedback` | 在回退时写清未通过的验收项与修正要求。 |
| `当前阶段已经执行 3 次` | 当前 run 已被阻塞，由主 Agent 接管或重新拆分任务，不能靠新 taskId 绕过。 |
| `工作流已过期、不存在` | 工作流只保存在当前 MCP 进程；重启或超过 24 小时后需重新开始。 |
| 文件路径或凭据被拒绝 | 检查项目授权、路径别名、UTF-8、隐藏分量与疑似凭据内容。 |
