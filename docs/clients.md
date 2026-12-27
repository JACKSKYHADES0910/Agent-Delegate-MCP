# 客户端接入

`server.mjs` 使用标准输入输出承载 MCP JSON-RPC。客户端只需启动本地进程并完成初始化。主 Agent 可以是 Codex、Claude Code、Gemini CLI 或其他支持 stdio MCP 的工具。

## 前置条件

1. 安装 Node.js 22 或更高版本。
2. 准备至少一个可用订阅：DeepSeek Harness 登录，或某个 API 环境变量。
3. API 密钥放在启动客户端的进程环境中，或使用客户端自己的秘密注入机制。
4. `install.ps1` 和 `setup.mjs` 只自动注册 Codex；其他客户端按本文手动添加服务。
5. 修改客户端、安装器或 MCP 配置后，重启客户端并新建会话。

新的 Harness 配置在 profile 内保存 `dshCmd`，通用 MCP 入口不再需要 Harness 专用位置参数：

```json
{
  "defaultProfile": "desktop",
  "profiles": {
    "desktop": {
      "type": "harness",
      "model": "deepseek-flash",
      "dshCmd": "C:/Applications/DeepSeekHarness/dsh.cmd",
      "projects": ["D:/Project/Example"]
    }
  }
}
```

若 `dshCmd` 省略，服务仍会沿 `PATH` 查找 `dsh.cmd`。旧版在 MCP `args` 中追加的 Harness 路径只用于升级兼容，新配置不应继续使用。

## Codex

推荐在目标项目目录运行统一安装入口：

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

安装器只写用户自己的 Codex 配置。开发验证时设置临时 `CODEX_HOME` 与 `AGENT_DELEGATE_CONFIG`，具体见 [配置文档](configuration.md)。

手动注册的最小命令：

```powershell
codex mcp add agent_delegate -- node "C:/absolute/path/server.mjs"
```

使用 API 订阅且不把配置放在默认路径时，在 `config.toml` 中写路径与允许传递的变量名：

```toml
[mcp_servers.agent_delegate]
command = "node"
args = ["C:/absolute/path/server.mjs"]
tool_timeout_sec = 400
env_vars = ["DEEPSEEK_API_KEY"]

[mcp_servers.agent_delegate.env]
AGENT_DELEGATE_CONFIG = "C:/absolute/path/config.json"
```

增加新的 API 环境变量后，重新运行 `node setup.mjs install` 更新 `env_vars`，或手动修改配置。

## Claude Code

在已受信任的项目目录执行，或按 Claude Code 提示接受目录信任。用户级注册示例：

```powershell
claude mcp add --scope user agent_delegate -- node "C:/absolute/path/server.mjs"
```

使用自定义配置路径时只把路径传给服务：

```powershell
claude mcp add --scope user agent_delegate -e AGENT_DELEGATE_CONFIG="C:/absolute/path/config.json" -- node "C:/absolute/path/server.mjs"
```

API 密钥通过启动 Claude Code 的进程环境提供，由本地 MCP 子进程继承。不要把密钥值写进仓库脚本或公开配置。Claude Code 在未受信任目录中可能跳过用户级 MCP 健康检查。

```powershell
claude mcp list
```

受信任目录中应看到 `agent_delegate ... Connected`。

## Gemini CLI

注册到用户配置：

```powershell
gemini mcp add agent_delegate node "C:/absolute/path/server.mjs" --scope user --timeout 400000
```

自定义配置路径时增加：

```powershell
--env AGENT_DELEGATE_CONFIG=C:/absolute/path/config.json
```

Gemini CLI 会在未受信任工作区中禁用 MCP，包括用户级 MCP。请先进入受信任项目，或在允许的测试环境中设置 `GEMINI_CLI_TRUST_WORKSPACE=true`。API 密钥由启动 Gemini CLI 的进程环境提供。

```powershell
gemini mcp list
```

连接成功时显示 `agent_delegate ... Connected`。

## 其他 stdio MCP 客户端

客户端字段名和超时单位不同，下面的 JSON 只是通用示意。超时值应覆盖 Worker 最长六分钟的执行时间。

```json
{
  "mcpServers": {
    "agent_delegate": {
      "command": "node",
      "args": ["C:/absolute/path/server.mjs"],
      "env": {
        "AGENT_DELEGATE_CONFIG": "C:/absolute/path/config.json"
      }
    }
  }
}
```

API 密钥不要写进这个 JSON。若客户端不继承父进程环境，使用它自己的秘密注入能力。

## 工具清单

| 工具 | 作用 |
| --- | --- |
| `agent_status` | 查看订阅与本地就绪状态；`live=true` 会发起小额计费自检。 |
| `agent_delegate` | 一对一委派；支持 `report`、`draft`、`patch` 与显式文件。 |
| `agent_revise` | 同一 taskId 的两次以内修订，固定原订阅与材料快照。 |
| `agent_workflow_start` | 启动九阶段开发流程并锁定 route 与输入快照。 |
| `agent_workflow_step` | 提交主阶段判定或执行当前 Worker 阶段。 |
| `agent_workflow_status` | 查看阶段、尝试次数、产物与转换摘要。 |
| `agent_workflow_cancel` | 取消空闲 run；在途 Worker 使用 MCP 取消通知。 |

MCP 协议支持 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`。工具清单元数据只公布 `agent_*`；旧会话缓存中的 `dsh_*` 调用仍在服务进程内部映射。

## 客户端验证方式

- Codex：在隔离 `CODEX_HOME` 注册后，通过 App Server 的 `mcpServerStatus/list` 查看服务名、版本和七个工具。
- Claude Code：隔离配置目录、受信任测试目录中运行 `claude mcp list`。
- Gemini CLI：临时受信任工作区中运行 `gemini mcp list`。
- 通用协议：`node setup.mjs check` 和自动化回归使用真实 stdio 子进程握手。

这些检查证明当前版本可以连接、发现工具并完成协议握手。真实模型调用由 `node server.mjs --live` 单独验证；Chat Completions 路由使用本机模拟服务测试，不消耗真实第三方 API 密钥。
