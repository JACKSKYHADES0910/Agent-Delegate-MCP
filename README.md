# Agent Delegate MCP

一个本地运行、通过 stdio 连接的 MCP 服务。主代理可以选择 Codex、Claude Code、Gemini CLI 或其他支持本地 MCP 的客户端，把范围明确、可验证的文字任务交给指定订阅执行。订阅可以对应 DeepSeek Harness 登录，也可以对应一个 OpenAI 兼容的 Chat Completions API。

项目名和工具名使用通用的 Agent 命名。当前内置 DeepSeek Harness 与 Chat Completions 两条适配器，模型、端点和订阅名称由配置决定。更换主客户端通常只需改客户端注册，更换同协议模型只需改配置，接入不同协议时才需要增加适配器。

## 当前能力

- 可由 Codex、Claude Code、Gemini CLI 和其他本地 MCP 客户端分别注册，协议为 MCP `2025-11-25`，并兼容 `2025-06-18`、`2025-03-26`、`2024-11-05`。
- 用订阅名区分模型、端点、密钥环境变量和允许读取的项目目录。
- 支持 `deepseek-flash`、`deepseek-v4-pro`、带厂商前缀的模型 ID，以及服务商未来发布的兼容模型别名。
- 支持按订阅手动切换。失败、限流、超时或额度不足时立即停止，不静默切换到另一家服务。
- 只读取调用方明确列出的 UTF-8 文件，并限制在订阅允许的项目目录内。
- 提供最多三轮的验收修订，包括首次交付与两次返工。返工沿用原订阅、原任务和首次材料快照。
- API 密钥只从环境变量读取，配置文件只保存环境变量名。错误信息不回传上游正文或密钥。
- 无运行时 npm 依赖，支持 Node.js 22 及以上版本。

## 选一种方式开始

先安装 Node.js 22 或更高版本。Windows 用户可从发布包解压后运行下文命令，`.cmd` 启动器只在 Windows 上提供。Linux 和 macOS 可以直接使用 `node server.mjs`，Chat Completions 适配器不依赖 Windows。

### 1. 只有 OpenAI 兼容 API，没有 DeepSeek Harness

把 API 密钥保存在当前用户环境变量 `DEEPSEEK_API_KEY` 中，重新打开终端，然后运行：

```powershell
node setup.mjs init api
node setup.mjs install
```

`init api` 会生成默认配置，订阅名为 `api`，端点为 DeepSeek 官方 API。默认没有可读取的项目目录，因此可以直接执行纯文本任务。需要让模型读取文件时，在配置的 `projects` 中加入明确的本地绝对路径。

安装器只执行本地 MCP 握手和就绪检查，不调用收费模型。完成后完全退出并重启 Codex，新建会话。

### 2. 使用已有的 DeepSeek Harness 桌面登录

确认 DeepSeek Harness 桌面端已经登录，它的 `dsh.cmd` 在 `PATH` 中。无需创建 API 密钥，也不需要配置文件：

```powershell
node setup.mjs install
```

没有配置文件和 `AGENT_DELEGATE_CONFIG` 时，新版会使用内置的 `desktop` 订阅，默认模型为 `deepseek-flash`。这个入口沿用 Codex 的已信任项目规则。DeepSeek Harness 适配器目前依赖 Windows 桌面端及其安装布局。

### 3. 同时准备桌面登录与 API 订阅

```powershell
node setup.mjs init multi
# 按需编辑生成的配置，为每个订阅填写允许读取的项目路径。
node setup.mjs install
```

默认订阅为 `desktop`。调用时可通过 `profile` 选择 `api` 或其他自定义订阅。若没有 DeepSeek Harness 桌面端，请选择第 1 种方式，或在配置中把 `defaultProfile` 改为 API 订阅。

Windows 用户也可以运行 `Install.cmd` 和 `Uninstall.cmd`。它们调用同一个安装器。安装器会写入 `~/.codex/agent-delegate` 管理运行的八个文件，并注册 `[mcp_servers.agent_delegate]`。新安装默认不修改全局协作规则。旧版已经由本工具管理过的规则会在升级时更新为新名称。需要把自动委派偏好写入 Codex 的 `AGENTS.md` 或 `AGENTS.override.md` 时，显式运行：

```powershell
node setup.mjs install --auto-delegate
```

## 验证

安装后的离线握手：

```powershell
node setup.mjs check
node server.mjs --check
```

对默认订阅执行一次真实联网算术自检。该命令会产生一次很小的模型用量：

```powershell
node server.mjs --live
node server.mjs --live <订阅名>
```

在 Codex 新会话中可以明确说：

> 调用 agent_status，再调用 agent_delegate，让它只计算 73 加 29，报告工具返回结果和用量。

正确结果是 102。助手自己算出 102 不能证明 MCP 工具已连接到模型。

## 配置订阅

默认配置文件为 `~/.agent-delegate/config.json`。可用 `AGENT_DELEGATE_CONFIG` 指向另一个本地绝对路径。配置文件只写环境变量名，不写密钥：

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
      "projects": ["D:\\Project\\Example"]
    }
  }
}
```

`chat-completions` 接受 HTTPS 基址，或仅限本机回环地址的 HTTP 基址。基址不要带账号、查询参数、片段或末尾的 `/chat/completions`。`projects` 为空时拒绝读取任何文件。Kimi 示例来自其公开的 Chat Completions 文档，本项目未使用真实 Kimi 密钥做线上验证，实际模型可用性和额度以服务商为准。

完整字段、两个初始化预设、配置更新与错误处理见 [docs/configuration.md](docs/configuration.md)。

## MCP 工具

| 工具 | 参数 | 行为 |
| --- | --- | --- |
| `agent_status` | `profile?`、`live?` | 返回订阅列表、默认订阅和所选订阅的本地就绪状态。`live=true` 会发起一次小额自检。 |
| `agent_delegate` | `task`、`profile?`、`project?`、`files?`、`mode?` | 把任务与显式文件交给所选订阅。`mode` 支持 `report`、`draft` 和 `patch`。 |
| `agent_revise` | `taskId`、`feedback` | 使用原订阅、首次输入和上一版输出修订，同一任务共三轮（首次加两次修订）。不能更换订阅或增加文件。 |

单次任务最多 12,000 字符，最多 160 个不重复的相对文件名，提示词与文件编码后合计上限为 768 KiB。报告超过 2,000 字符，或模式为 `draft`、`patch` 时，完整候选内容写入系统临时目录，MCP 返回路径与短预览。候选内容不会写入项目。

每个 MCP 进程一次只运行一个任务。可修订状态只保存在内存中，保留最近八项，每项三十分钟后过期。进程重启、拒绝、超时、取消或修订未产生变化都会结束该任务编号。

## 接入其他客户端

- Codex 使用安装器生成的配置。也可以运行 `codex mcp add` 手动注册。
- Claude Code 使用 `claude mcp add --scope user agent_delegate -- node <绝对路径> [dsh.cmd]`。
- Gemini CLI 使用 `gemini mcp add agent_delegate node <绝对路径> [dsh.cmd] --scope user --timeout 400000`，并在受信任工作区中启用 MCP。
- 其他支持 stdio 的 MCP 客户端直接启动 `node <绝对路径>/server.mjs [dsh.cmd]`。

具体命令、环境变量传递方式以及不同客户端的信任限制见 [docs/clients.md](docs/clients.md)。

## 数据与权限

发送任务或文件前，程序会检查路径、隐藏文件、常见凭据模式、二进制内容、符号链接、硬链接和大小上限。这些检查用于降低误发风险，无法证明任意文本都不含敏感信息。发送前仍要确认材料允许交给目标服务商。

Chat Completions 适配器执行一次非流式请求，拒绝重定向、工具调用、被截断的响应、异常角色和超大响应。Harness 适配器为每个任务启动独立的只读进程，关闭模型工具、技能和桌面端反向委派插件。两种适配器都不会自动遍历项目或执行模型给出的命令。

## 兼容与发布状态

这是本地 MCP 服务包。它不依赖某一个 IDE 的插件清单，也不提供托管网关。当前通过 GitHub 源码与 Release 分发，`package.json` 保持 `private: true`，避免误触发 npm 发布。版本、适配器边界与扩展步骤见 [docs/architecture.md](docs/architecture.md)，后续方向见 [docs/roadmap.md](docs/roadmap.md)。

v1 的 `codex_to_dsh` 配置、`codex-to-dsh` 安装目录和旧协作规则会在安装 2.0 时自动迁移到 `agent_delegate` 与 `agent-delegate`。工具清单元数据只公布 `agent_*` 名称。旧会话保留的 `dsh_*` 调用会在当前服务进程内映射到新工具，便于平滑重启。

## 当前验证证据

2026-12-27 的本地验证包括 26 项自动化测试、离线 MCP 握手、真实 DeepSeek Harness 联网调用，以及三个客户端连接检查。

| 检查 | 结果 |
| --- | --- |
| 自动化回归 `node --test` | 26 项全部通过，覆盖安装回滚、模拟 API 路由、权限隔离、取消、超时和修订上限。 |
| 离线握手 `node setup.mjs check` | 通过，工具清单包含三个 `agent_*` 工具，未调用模型。 |
| 真实 Harness 调用 `node server.mjs --live` | 通过，耗时约 5.3 秒，返回 680 tokens。模型用量会随运行变化。 |
| Codex CLI 0.180.0-alpha.5.1 | App Server 的 MCP 状态返回 `agent-delegate-mcp 2.0.0` 与三个工具。 |
| Claude Code 2.1.358 | 在受信任目录中执行 `claude mcp list` 显示 Connected。 |
| Gemini CLI 0.74.1 | 在受信任工作区中执行 `gemini mcp list` 显示 Connected。 |

Chat Completions 路径使用本机模拟服务验证请求、鉴权、限流、重定向、超时、取消和输出限制，没有使用付费第三方 API 密钥。GitHub Actions 会运行 Linux 与 Windows、Node.js 22 与 24 的回归矩阵，但不接触真实账号。

完整审核记录与已知边界见 [docs/audit-v2.md](docs/audit-v2.md)。

## 许可证

[MIT](LICENSE)
