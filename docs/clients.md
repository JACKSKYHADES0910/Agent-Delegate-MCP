# 客户端接入

`server.mjs` 使用标准输入输出承载 MCP JSON-RPC。客户端只需要能启动一个本地进程，并完成 MCP 初始化与工具调用。下文命令里的 `<server>` 指解压目录中 `server.mjs` 的绝对路径，`<shim>` 只在需要使用 DeepSeek Harness 时指向 `dsh.cmd`，`<config>` 指订阅配置的绝对路径。

## 前置条件

1. 安装 Node.js 22 或更高版本。
2. 把运行所需的 API 密钥放入客户端进程能读取的环境变量，或在客户端已有的秘密注入机制中配置。配置文件只保存环境变量名。
3. 使用 Chat Completions 订阅时，可以省略 `<shim>`。
4. 使用 DeepSeek Harness 订阅时，需要 Windows、已登录的 DeepSeek Harness 桌面端和它的 `dsh.cmd`。
5. 修改客户端配置或 Codex 安装后，完全重启对应客户端，再新建会话。

如果使用默认配置文件 `~/.agent-delegate/config.json`，不需要设置 `AGENT_DELEGATE_CONFIG`。使用其他位置时，在客户端环境中设置这个变量。

## Codex

推荐用项目自带安装器管理路径与环境变量白名单：

```powershell
node setup.mjs init api
node setup.mjs install
```

安装器会：

- 把运行文件放入 `~/.codex/agent-delegate`。
- 在 `~/.codex/config.toml` 写入 `[mcp_servers.agent_delegate]`。
- 把配置中所有 `apiKeyEnv` 名称写入 `env_vars`，不写入变量值。
- 通过真实 stdio MCP 握手检查工具清单和默认订阅是否就绪。
- 默认保留用户的全局规则。显式加 `--auto-delegate` 时，才写入或更新带管理标记的自动委派偏好。

使用 DeepSeek Harness 且没有配置文件时，安装器会把检测到的 `dsh.cmd` 作为第二个参数注册。

手动注册的最小命令：

```powershell
codex mcp add agent_delegate -- node "<server>"
```

使用 Harness 时追加 `"<shim>"`。手动注册时，可在 `config.toml` 中为 API 订阅增加环境变量白名单：

```toml
[mcp_servers.agent_delegate]
command = "node"
args = ["C:/absolute/path/server.mjs"]
env_vars = ["DEEPSEEK_API_KEY"]
tool_timeout_sec = 400
```

新增一个使用新环境变量的 API 订阅后，应重新运行 `node setup.mjs install`，让安装器刷新 `env_vars`，或在 Codex 配置中手动加入变量名。

## Claude Code

在已受信任的项目目录中执行，或按 Claude Code 提示接受该目录的信任确认。用户级服务配置示例：

```powershell
claude mcp add --scope user agent_delegate -- node "<server>"
```

使用 Harness 时：

```powershell
claude mcp add --scope user agent_delegate -- node "<server>" "<shim>"
```

使用自定义配置路径时，通过 `-e` 只传路径：

```powershell
claude mcp add --scope user agent_delegate -e AGENT_DELEGATE_CONFIG="<config>" -- node "<server>"
```

API 密钥应放在启动 Claude Code 的进程环境中，让本地 MCP 子进程继承。不要为了省一步把密钥值写进仓库配置或公开脚本。Claude Code 在未受信任目录中可能跳过用户级 MCP 健康检查，此时先在界面中确认目录信任。

检查连接：

```powershell
claude mcp list
```

在受信任目录中，应看到 `agent_delegate ... Connected`。

## Gemini CLI

Gemini CLI 的用户级注册示例：

```powershell
gemini mcp add agent_delegate node "<server>" "<shim>" --scope user --timeout 400000
```

API 订阅可以省略 `"<shim>"`。使用自定义配置路径时增加 `--env AGENT_DELEGATE_CONFIG=<config>`。API 密钥同样由启动 Gemini CLI 的进程环境提供。

Gemini CLI 会在未受信任工作区中禁用 MCP 服务，包括用户级服务。请在受信任项目中运行，或按 Gemini CLI 的工作区信任流程启用。本轮验证使用项目级配置并在受信任工作区中执行：

```powershell
gemini mcp list
```

连接成功时显示 `agent_delegate ... Connected`。

## 其他本地 MCP 客户端

多数客户端使用类似 JSON 的 stdio 配置。字段名和超时单位由各客户端决定，下面的 `timeout` 只是示例，不应直接假设所有客户端都使用毫秒：

```json
{
  "mcpServers": {
    "agent_delegate": {
      "command": "node",
      "args": [
        "C:/absolute/path/server.mjs"
      ],
      "env": {
        "AGENT_DELEGATE_CONFIG": "C:/absolute/path/config.json"
      }
    }
  }
}
```

需要在客户端中调用真实任务时，工具调用最长可能等待六分钟。请把工具超时设置为大于六分钟。API 密钥不要写进这个 JSON。若客户端不会继承父进程环境，使用它自己的密钥注入能力，或通过系统环境变量启动客户端。

## 协议与工具

服务在初始化时协商协议版本。支持列表为 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`，响应使用换行分隔的 JSON-RPC 消息。

| 工具 | 典型调用 |
| --- | --- |
| `agent_status` | `{"profile":"api"}` 检查指定订阅，可加 `"live":true` 做一次计费自检。 |
| `agent_delegate` | `{"task":"列出未使用参数","files":["src/a.c"],"profile":"api","mode":"report"}` |
| `agent_revise` | `{"taskId":"返回值中的编号","feedback":"第 2 项缺少证据"}` |

工具清单只返回 `agent_*` 名称。v1 会话里遗留的 `dsh_*` 调用仍由当前服务进程内部映射，便于升级后完成重启。不要在新配置或新文档里继续使用旧名称。

## 2026-12-27 实际连接记录

| 客户端 | 版本 | 检查方式 | 结果 |
| --- | --- | --- | --- |
| Codex CLI | 0.180.0-alpha.5.1 | 在隔离的 `CODEX_HOME` 注册，连接 App Server 的 `mcpServerStatus/list` | 返回服务名 `agent-delegate-mcp 2.0.0` 与三个 `agent_*` 工具 |
| Claude Code | 2.1.358 | 隔离配置目录注册，标记测试目录受信任，运行 `claude mcp list` | `Connected` |
| Gemini CLI | 0.74.1 | 在临时受信任工作区注册，运行 `gemini mcp list` | `Connected` |
| 通用 stdio MCP 客户端 | 仓库内测试客户端 | `node setup.mjs check` 与完整回归 | 握手、工具清单和调用通过 |

三个客户端检查只证明当前版本能完成 MCP 连接与工具发现。真实模型调用由 `node server.mjs --live` 单独验证；Chat Completions 路由使用本机模拟服务回归，未使用真实第三方 API 密钥。
