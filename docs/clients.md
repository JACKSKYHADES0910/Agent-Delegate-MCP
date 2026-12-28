# 客户端接入

`server.mjs` 使用标准输入输出承载 MCP JSON-RPC。主 Agent 可以是 Codex、Claude Code、Gemini CLI 或其他支持 stdio MCP 的客户端。所有客户端使用同一组工具；异步后台任务、Doorbell、能力中介和 Work Buffer 都不绑定某个供应商或客户端。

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
  "capabilities": [],
  "profiles": {
    "desktop": {
      "type": "harness",
      "model": "deepseek-flash",
      "dshCmd": "C:/Applications/DeepSeekHarness/dsh.cmd",
      "projects": ["D:/Project/Example"],
      "defaultProject": "D:/Project/Example"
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

Codex 中建议把 `agent_job_start` 当作非阻塞派发入口，在自然检查点调用 `agent_job_wait`。即使客户端不把服务日志通知显示给模型，长轮询仍可正常工作。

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

客户端字段名和超时单位不同，下面的 JSON 只是通用示意。超时值应覆盖 Worker 最长六分钟的执行时间；`agent_job_wait` 自身最长等待 60 秒。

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

当前工具清单共 16 项：

| 工具 | 作用 |
| --- | --- |
| `agent_status` | 查看订阅与本地就绪状态；`live=true` 会发起小额计费自检。 |
| `agent_delegate` | 同步 1-to-1 委派，支持 `report`、`draft`、`patch` 与显式文件。 |
| `agent_revise` | 同一 taskId 的两次以内修订，固定原订阅与材料快照。 |
| `agent_workflow_start` | 启动九阶段开发流程并锁定 route 与输入快照；有受信任项目时默认开启 Work Buffer。 |
| `agent_workflow_step` | 提交主阶段判定或执行当前 Worker 阶段。 |
| `agent_workflow_status` | 查看阶段、尝试次数、产物、计划表与 Buffer 状态。 |
| `agent_workflow_cancel` | 取消空闲 run；在途 Worker 使用 MCP 取消通知。 |
| `agent_job_start` | 异步启动 1-to-1 或 1-to-N session；立即返回 sessionId 与 jobId。 |
| `agent_job_status` | 查看快照、作业、待处理 Doorbell、计划表与用量摘要。 |
| `agent_job_wait` | Doorbell 长轮询；领取事件并返回通用优先级建议。 |
| `agent_job_reply` | 幂等回复、批准/拒绝能力、反馈、重试或接管。 |
| `agent_job_cancel` | 取消单个 assignment 或整个 session。 |
| `agent_capability_catalog` | 查看配置中显式声明的 Skill/MCP/plugin 描述符；不扫描本机。 |
| `agent_work_buffer` | 列出、读取或追加条目，按可信项目发现并接管未完成会话。 |
| `agent_plan_update` | 写入带状态图标和验收条件的主 Agent 计划表。 |
| `agent_work_finalize` | 生成用户可读最终记录并清理迭代 Work Buffer。 |

MCP 协议支持 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`。工具清单元数据只公布 `agent_*`；旧会话缓存中的 `dsh_*` 调用仍在服务进程内部映射。

## 后台通知与长轮询

服务在 `initialize` 响应中声明 `logging`。默认日志级别为 `info`。通过 `logging/setLevel` 设为 `notice` 或更高即可关闭提醒，事件照常入队。以下是提醒示例。

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/message",
  "params": {
    "level": "info",
    "logger": "agent-delegate-doorbell",
    "data": {
      "eventId": "event-id",
      "sessionId": "session-id",
      "jobId": "job-id",
      "kind": "capability_request",
      "blocking": true
    }
  }
}
```

通知不包含 Worker 正文、文件内容、租约编号或能力参数。宿主决定是否唤醒主 Agent。可把 `agent_job_wait` 的 `timeoutMs` 设为 0，在每个工作检查点和收尾前查收，也可长轮询。超时只表示本次没有可领取的事件，用 `agent_job_status` 区分仍在执行和已被领取。

重新允许 `info`、接管旧会话或租约到期仍无人领取时会再次提醒。用 `eventId` 去重，并把本次领取的 `leaseId` 交给 `agent_job_reply`。租约过期后必须重领。外部工具操作仍由主 Agent 核对执行记录，不能因收到重复提醒再次执行。

从 v2.3.0 起，主 Agent 可以在新连接上显式接管。先调用 `agent_work_buffer` 的 `discover` 和 `recover`，再查状态和处理事件。参数与限制见[配置说明](configuration.md#重启后接管)。

## 异步使用示例

主 Agent 的基本循环：

1. `agent_capability_catalog` 查看配置目录，主 Agent 自己确认本机确实存在该项工具。
2. `agent_job_start` 传入 1 至 8 个 assignment，可附共享 `plan`。未声明的 `capabilityIds` 视为无效。
3. `agent_job_wait` 等待 `question`、`capability_request`、`job_result` 或 `job_failed`。
4. 对能力申请，主 Agent 决定 `approve`、`deny` 或 `takeover`。`approve` 可附带新 `grant`，也可返回脱敏结果。只授权不扣次数，服务不会执行工具。
5. 在需求评审后调用 `agent_plan_update`，持续更新 `pending`、`in_progress`、`review`、`completed` 等状态。
6. 对 `job_result` 使用 `ack`、`feedback` 或 `takeover`；对 `job_failed` 使用 `retry` 或 `takeover`。
7. 所有 assignment 结束后调用 `agent_work_finalize`，得到精炼 Markdown 记录并清理迭代缓存。

默认 Worker 没有任何能力。即使 assignment 通过 `capabilityIds` 预授权，Worker 请求发生时仍会生成 Doorbell，主 Agent 必须明确批准并亲自执行。

## 客户端验证方式

- Codex：在隔离 `CODEX_HOME` 注册后，通过 App Server 的 `mcpServerStatus/list` 查看服务名、版本和 16 个工具。
- Claude Code：隔离配置目录、受信任测试目录中运行 `claude mcp list`。
- Gemini CLI：临时受信任工作区中运行 `gemini mcp list`。
- 通用协议：`node setup.mjs check` 使用真实 stdio 子进程握手并核对 16 个工具。

这些检查证明当前版本可以连接、发现工具并完成协议握手。真实模型调用由 `node server.mjs --live` 单独验证；Chat Completions 路由使用本机模拟服务测试，不消耗真实第三方 API 密钥。

## 上传前隐私检查

在仓库根目录运行：

```powershell
node scripts/check-privacy.mjs
```

检查范围包括 Git 已跟踪和未被忽略的 Markdown 文件。`工作纪要.local.md`、`.agent-delegate` 和 `.local` 应保持忽略，不应随客户端或测试配置提交。
