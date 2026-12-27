![Agent Delegate MCP](docs/assets/banner.svg)

# Agent Delegate MCP

[![Tests](https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/JACKSKYHADES0910/Agent-Delegate-MCP?display_name=tag)](https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases)
[![License](https://img.shields.io/github/license/JACKSKYHADES0910/Agent-Delegate-MCP)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)

Agent Delegate MCP 是一个本地 Agent 协作枢纽。它让 Codex、Claude Code、Gemini CLI 等主 Agent 把边界明确的任务交给可替换的 Worker 模型，同时把需求判断、代码写入、测试、验收和最终交付权留在主 Agent 手中。

## Agent 是什么，为什么要把它们连起来

Agent 不只是会回答问题的模型。它还能读取材料、调用工具、修改项目并检查结果。能力越强，一次任务里需要承担的工作也越杂：理解目标、澄清歧义、查找上下文、生成方案、写代码、审查、运行测试、处理失败和决定何时停止。

把这些事情全部压给一个模型，容易出现三个问题：

- 主上下文被大量草稿和试错过程占满，后面真正需要判断时反而缺少空间。
- 主模型和 Worker 的职责混在一起，返工没有边界，任务编号和材料越派越乱。
- 换一个模型或 API 时，客户端配置、鉴权和任务协议都要重写。

Agent Delegate MCP 把协作拆成三个稳定角色：

| 角色 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| 主 Agent | 需求串讲、评审、决定方案、写文件、执行命令、自验证、联调与最终交付 | 不把未经确认的材料发给外部服务 |
| MCP 服务 | 权限检查、输入快照、订阅路由、阶段状态机、次数限制、统一结果格式 | 不替主 Agent 改项目，也不执行模型建议的命令 |
| Worker | 在明确阶段和输入内生成反串讲、说明文档、代码差异或其他文字产物 | 没有文件、命令、网络或再次委派工具 |

客户端和模型服务因此可以分别替换。Codex 可以换成 Claude Code 或 Gemini CLI，DeepSeek Harness 可以换成 OpenAI 兼容 API 或其他协议适配器，三者不需要互相重写。

```mermaid
flowchart LR
  M["主 Agent<br/>Codex / Claude Code / Gemini"] -->|stdio MCP| S["Agent Delegate MCP"]
  S --> C["权限与材料快照"]
  S --> R["订阅路由<br/>profile / model"]
  S --> W["可选工作流状态机"]
  C --> A["Provider Adapter"]
  R --> A
  W --> A
  A --> H["DeepSeek Harness"]
  A --> K["Chat Completions API"]
  M -->|唯一写入与验收权| P["项目 / 测试 / 交付"]
  A -.->|无工具| X["不直接写项目"]
```

## 开发流程怎样避免混乱

2.1 版本新增可选的九阶段开发工作流。主 Agent 决定每个评审门是否通过，Worker 只执行被指定的阶段。评审失败时，只能回到状态表明确允许的上游阶段，不能自由跳转或靠新建任务绕过次数。

| 阶段 | 执行者 | 产物 | 通过后 | 主要回退路径 |
| --- | --- | --- | --- | --- |
| 需求串讲 | 主 Agent | 需求简报 | 反串讲 | — |
| 需求反串讲 | Worker | 理解、差异、假设与验收点 | 需求对齐 | 由对齐阶段触发 |
| 需求对齐 | 主 Agent | 对齐后的需求 | 说明文档 | 需求串讲 / 反串讲 |
| 说明文档 | Worker | 接口、流程、数据与测试方案 | 文档评审 | 由评审触发 |
| 文档评审 | 主 Agent | 通过或具体缺口 | Coding | 说明文档 / 对齐 / 需求串讲 |
| Coding | Worker | 候选 unified diff | Coding Review | 由评审触发 |
| Coding Review | 主 Agent | 独立验收结论 | 自验证 | Coding / 说明文档 / 需求串讲 |
| 自验证 | 主 Agent | 实际命令、测试证据与风险 | 联调 | Coding / 说明文档 / 需求串讲 |
| 联调 | 主 Agent | 集成与回归证据 | 完成 | Coding / 说明文档 / 需求串讲 |

规则固定而清晰：

- 每个 Worker 阶段按 `(runId, stage)` 最多执行 3 次，失败也消耗一次，回退不重置。
- 非通过判定必须给出具体反馈；主阶段缺少要求的产物会被拒绝。
- Worker 不能伪造主阶段判定，也不能在工作流中切换订阅或重读磁盘。
- 主 Agent 在 Coding Review 通过后自行应用选定改动、执行测试并填写证据。
- 整条流程最多 24 次转换，状态保存在当前 MCP 进程内，24 小时过期。
- 上库转测与 DTS 不在本版范围。

上下文图、正常推进与回退顺序图、数据流图、工具接口和数据结构见 [低层设计（LLD）](docs/lld.md)。

## 一条命令安装

安装脚本面向 Windows PowerShell，要求本机已有 Node.js 22 或更高版本，以及以下至少一种后端：

- 已登录的 DeepSeek Harness Desktop；
- 当前用户环境变量 `DEEPSEEK_API_KEY`。

在希望默认允许读取的项目目录打开 PowerShell，执行：

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

脚本会完成整条安装链路：

1. 从同一 Release 下载源码 ZIP 和 `SHA256SUMS.txt`，校验摘要。
2. 解压到临时目录，保持安装目录干净。
3. 运行 `setup.mjs install --mode auto`，自动探测 Harness 与 API 环境。
4. 根据探测结果生成 `desktop`、`api` 或 `multi` 订阅，密钥只保留在环境变量。
5. 把运行文件安装到 `~/.codex/agent-delegate`，注册 `[mcp_servers.agent_delegate]`。
6. 通过真实 stdio MCP 握手检查工具清单和默认订阅，不发起收费模型请求。
7. 任一步失败时回滚本次写入，成功后清理临时目录。

脚本只会写入当前安装目标。已有 `config.json` 不会被覆盖；当前目录如果是普通项目目录，会成为第一个允许读取的默认项目。在用户主目录、磁盘根目录或解压包目录运行时不会自动授权该目录。

安装后完全退出并重新打开 Codex，新建会话。也可以直接从源码运行同一安装器：

```powershell
node setup.mjs install --mode auto --project D:\Project\Example
```

高级模式、配置字段、已有配置更新和卸载见 [安装与配置](docs/configuration.md)。

## 怎么调用

简单的一对一委派保留原有三个工具：

| 工具 | 用途 |
| --- | --- |
| `agent_status` | 查看订阅与本地就绪状态。`live=true` 会执行一次小额计费自检。 |
| `agent_delegate` | 传入任务与显式文件，由指定订阅生成报告、草稿或补丁。 |
| `agent_revise` | 用原任务、原订阅和首次材料快照做最多两次返工。 |

需要九阶段流程时使用独立工作流层：

| 工具 | 用途 |
| --- | --- |
| `agent_workflow_start` | 创建 run，固定任务、文件快照、订阅和模型，进入需求串讲。 |
| `agent_workflow_step` | 主阶段提交判定与证据；Worker 阶段执行一次生成并自动推进。 |
| `agent_workflow_status` | 查看当前阶段、可用判定、尝试次数、产物摘要和转换历史。 |
| `agent_workflow_cancel` | 取消空闲 run。正在执行的 Worker 由 MCP 取消通知中止。 |

第一次验证可以说：

> 调用 agent_status，再调用 agent_delegate，让它只计算 73 加 29，报告工具返回结果和用量。

若使用工作流，可以让主 Agent 从 `agent_workflow_start` 开始，并严格按每一步返回的阶段说明继续。

## 替换客户端或后端

- **替换主 Agent**：Codex、Claude Code、Gemini CLI 和其他支持 stdio MCP 的客户端都可以注册同一个本地服务。接入命令与信任限制见 [客户端接入](docs/clients.md)。
- **替换模型或 API**：给新模型起一个订阅名，填写模型 ID、基址和密钥环境变量即可继续使用同一组 MCP 工具。完整字段见 [订阅配置](docs/configuration.md)。
- **新增协议**：在独立适配器中实现统一的 `fields / validate / status / run` 契约，再在路由表注册。现有工具与工作流无需改动。扩展步骤见 [架构说明](docs/architecture.md)。

## 安全边界

- 只读取调用方明确列出的 UTF-8 文件，限制在订阅授权的 `projects` 内，不自动遍历项目。
- 拒绝隐藏路径、符号链接、目录联接、硬链接、设备名、常见凭据模式、NUL 和超过 768 KiB 的输入。
- 每个订阅分别保存环境变量名和项目范围，切换订阅不会继承其他订阅的文件权限。
- Chat Completions 仅允许 HTTPS 或本机回环 HTTP，拒绝重定向、工具调用、异常角色、截断结果和超大响应。
- Worker 无工具，不能写项目、执行命令或再次委派。主 Agent 负责审查所有候选内容。
- 工作流产物保存在当前进程内存中，状态响应的预览、摘要和临时文件可随时清理。进程重启后工作流不会恢复。
- 环境变量与文件规则只是降低误发风险的边界，不能代替调用方对保密、隐私和授权范围的判断。

## 文档与验证

- [低层设计 LLD](docs/lld.md)：接口设计、业务流、数据结构、上下文图、顺序图和数据流图。
- [架构与扩展](docs/architecture.md)：模块边界、适配器契约和兼容策略。
- [订阅与安装配置](docs/configuration.md)：字段、自动探测、预设和错误处理。
- [客户端接入](docs/clients.md)：Codex、Claude Code、Gemini CLI 与通用 stdio 配置。
- [路线图](docs/roadmap.md)：自动路由、持久任务、更多协议和跨平台 Harness。
- [2.0 审核记录](docs/audit-v2.md) 与 [2.1 审核记录](docs/audit-v2.1.md)：已发现问题、边界和实际验证证据。
- [变更日志](CHANGELOG.md) 与 [安全说明](SECURITY.md)。

许可证为 [MIT](LICENSE)。
