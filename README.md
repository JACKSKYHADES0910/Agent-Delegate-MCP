<p align="center">
  <a href="README.en.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner.zh-CN.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner.zh-CN.light.svg">
    <img src="docs/assets/banner.zh-CN.light.svg" alt="Agent Delegate MCP：主 Agent 通过 MCP Core 把受边界约束的工作交给 Worker。" width="100%">
  </picture>
</p>

<h1 align="center">Agent Delegate MCP</h1>

<p align="center"><strong>让 Codex、Claude Code 或 Gemini CLI 把代码审查、测试用例设计和补丁草拟交给 DeepSeek，减少主 Agent 的 Token 消耗。</strong></p>

<p align="center">本地 MCP Server 支持 DeepSeek Harness 和兼容 OpenAI Chat Completions 的 API。多个 Worker 可以并行工作，主 Agent 负责改文件、跑测试和验收。</p>

<p align="center">
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml"><img src="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml/badge.svg?branch=main&style=for-the-badge" alt="测试"></a>
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest"><img src="https://img.shields.io/github/v/release/JACKSKYHADES0910/Agent-Delegate-MCP?style=for-the-badge&logo=github&logoColor=white&label=release" alt="最新版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1c7c68?style=for-the-badge" alt="MIT 许可证"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="需要 Node.js 22 或更高版本">
  <a href="https://www.tensorblock.co/mcp/servers/github-jackskyhades0910-agent-delegate-mcp-826e635b"><img src="https://mcp-index.tensorblock.co/v1/servers/github-jackskyhades0910-agent-delegate-mcp-826e635b/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
</p>

<p align="center">
  <a href="#一行安装">安装</a> ·
  <a href="#30-秒理解">快速理解</a> ·
  <a href="#工作流始终可见">开发流程</a> ·
  <a href="#安全边界">安全边界</a> ·
  <a href="#技术细节">技术细节</a> ·
  <a href="docs/clients.md">客户端</a>
</p>

## 一行安装

在 Windows 上安装主 Agent（如 **Codex**）和 [Node.js 22+](https://nodejs.org/zh-cn/download)。按下表选好一种 Worker，再在项目目录打开 PowerShell，运行这条命令。

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

**第一次用？先选一个接收任务的 Worker。**

| 接入方式 | 安装前准备 |
| --- | --- |
| [DeepSeek Harness 桌面端](https://www.deepseek.com/download/) | 登录账号，在应用菜单里安装 `dsh` 命令。无需另配 API Key。 |
| [DeepSeek API](https://api-docs.deepseek.com/zh-cn/) | 将 API Key 存入 Windows 用户环境变量 `DEEPSEEK_API_KEY`，重新打开 PowerShell。无需安装 Harness。 |

**平时只需打开主 Agent。** MCP 会按需启动 `dsh`，不用一直开着 Harness 窗口。使用 [Kimi 等兼容 API](docs/configuration.md#多订阅与能力目录示例) 需手动配置，无需打开 Kimi Code。

重启 Codex，在新对话里试一句。离线检查不调用模型，实际委派可能计费。

> 先用 `agent_status` 离线检查。就绪后用 `agent_delegate` 让 Worker 为“只接受 1 到 100 的整数”设计边界测试，不传文件。请核对结果。

安装器只自动注册 Codex。Claude Code 和 Gemini CLI 请按[客户端说明](docs/clients.md)注册。

**支持 MCPB 的客户端**可以直接导入 [v2.3.0 安装包](https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/download/v2.3.0/agent-delegate-mcp-2.3.0.mcpb)。在 [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.JACKSKYHADES0910%2Fagent-delegate-mcp/versions/latest) 核对版本和 SHA-256，也可以查看 [Glama 项目页](https://glama.ai/mcp/servers/JACKSKYHADES0910/Agent-Delegate-MCP)。安装包使用 Node.js 22+，读取本机已有的 Worker 配置。首次使用请先按[配置指南](docs/configuration.md)设置订阅和项目授权。不要把密钥写进安装包。

<details>
<summary>窄屏终端的短行命令与安装步骤</summary>

```powershell
$u = (
  'https://github.com/' +
  'JACKSKYHADES0910/' +
  'Agent-Delegate-MCP/releases/' +
  'latest/download/install.ps1'
)
irm $u | iex
```

两种写法使用同一安装器。安装器保留已有订阅配置，不调用收费模型。

1. 下载当前 Release 的源码 ZIP 和 `SHA256SUMS.txt`。
2. 解压前校验 SHA-256。
3. 检测 Harness 与 API，自动生成 `desktop`、`api` 或 `multi` 配置。
4. 将 MCP 服务注册到 Codex，再执行离线握手。
5. 任一步失败时回滚本次新建文件，成功后清理临时目录。

</details>

## 小目录

- [30 秒理解](#30-秒理解)
- [委派与验收闭环](#委派与验收闭环)
- [异步协作与门铃](#异步协作与门铃)
- [Worker 权限与 Work Buffer](#worker-权限与-work-buffer)
- [为什么使用它](#为什么使用它)
- [工作流始终可见](#工作流始终可见)
- [时间线数据流](#时间线数据流)
- [一分钟开始使用](#一分钟开始使用)
- [安全边界](#安全边界)
- [技术细节](#技术细节)

## 30 秒理解

| 角色 | 做什么 | 不会做什么 |
| --- | --- | --- |
| **主 Agent** — Codex、Claude Code、Gemini 或其他 MCP 客户端 | 规划任务、读取结果、审查代码、修改文件、运行测试并决定是否验收 | 不会把整库控制权交给 Worker |
| **MCP Core** | 按订阅路由、约束项目与输入、调度异步任务、维护 Doorbell、能力权限、Work Buffer 与工作流状态 | 不改项目源码，不自动执行模型建议的命令 |
| **Worker** — DeepSeek Harness 或兼容 API | 只处理分配给自己的任务，返回受范围约束的文字、候选补丁或结构化请求 | 默认没有文件、Shell、网络、浏览器、Skill、MCP、插件或再次委派工具 |

一句话记住三个部分：**主 Agent 对结果负责，MCP Core 守住边界，Worker 只完成当前可见的一步任务。**

## 委派与验收闭环

<p align="center">
  <img src="docs/assets/delegation-flow.zh-CN.svg" alt="当前工作流程图：主 Agent 分配任务，Worker 执行并由主 Agent 验收；未通过时返工，达到三次上限或无进展时由主 Agent 接管。" width="100%">
</p>

这张图对应当前的简单委派工具。`agent_delegate` 把边界明确且允许外发的工作交给锁定的 Worker；主 Agent 独立验收结果。若具体验收项不通过且仍有次数，`agent_revise` 会在同一 `taskId`、同一订阅和同一输入快照下送回具体反馈；整个任务最多尝试三次，其中首次委派一次、最多返工两次。验收通过后由主 Agent 整合交付；达到次数上限、答复没有变化，或主 Agent 判断没有实质进展时，由主 Agent 自行接管完成。

这是简单委派闭环。完整开发过程使用下面的九阶段工作流，服务不会隐式启动该流程。主 Agent 仍可在任何阶段直接处理专用插件和实际操作。

图中颜色只作辅助：蓝色表示主 Agent，青色表示 Worker 与返工，金色表示任务分配或待修正，红色表示达到上限或无进展，绿色表示验收通过与交付。实线表示正常推进，唯一的青色虚线表示最多两次的 `agent_revise` 返工回路。

## 异步协作与门铃

<p align="center">
  <img src="docs/assets/async-doorbell.zh-CN.svg" alt="异步协作与门铃：主 Agent 异步派发 1 至 N 个 Worker，Doorbell 汇总问题、能力申请、结果与失败，主 Agent 决定是否处理，并共同使用 Work Buffer。" width="100%">
</p>

`agent_job_start` 接收 1 至 8 个 assignments，立即返回 `sessionId` 与各 `jobId`。一个 assignment 是 1 对 1，多个 assignment 是 1 对 N；每个 assignment 分别锁定订阅、模型、输入快照与能力权限，调度器同时执行的数量受 `maxConcurrency` 和全局并发上限约束。

默认发送 `info` 级门铃通知。新事件、恢复会话、重新开启通知和租约到期仍无人领取时，服务会发送不含正文的提示。宿主决定能否唤醒主 Agent。即使没看到通知，也应在工作间隙用 `agent_job_wait` 查收，传 `timeoutMs: 0` 可立即返回。用 `agent_job_reply` 回传本次领取的 `eventId` 和 `leaseId`。租约到期后需重新领取，旧租约无法提交决定。

后台任务不会阻塞主 Agent。Worker 需要提问、申请能力、返回结果或失败时，会在 Doorbell 队列生成事件。`agent_job_wait` 使用长轮询领取事件租约，并结合主 Agent 声明的 `focus.interruptible`、`switchCost` 与 `costByKind` 返回通用评分、原因码及 `handleNow`、`handleAfterCheckpoint`、`queue` 建议。服务只给建议，是否暂停当前工作由主 Agent 决定。事件可通过 `eventId` 幂等解决，重复或冲突的回复不会再次唤醒 Worker。

**重启后接管（从 v2.3.0 开始）**

1. 对原可信项目调用 `agent_work_buffer`，传 `action: "discover"` 和绝对路径 `project`。默认订阅不在原任务中时，指定原 `profile`。
2. 选择返回的 `sessionId`，用相同项目与订阅调用 `action: "recover"`。再用 `list` 查看计划和证据索引，用 `read` 核对条目。工作流的阶段、尝试次数和证据引用在 `workflow` 中。
3. 用 `agent_job_status` 检查状态，按租约领取事件。恢复后只能接管（`takeover`）或确认已有结果（`ack`）。在途请求可能已计费，请先核对。服务不会重发请求、恢复授权或继续旧工作流。主 Agent 完成核验后调用 `agent_work_finalize` 归档。

## Worker 权限与 Work Buffer

**能力权限**

Worker 默认没有任何 Skill、MCP、插件或工具权限。主 Agent 可以先查看自己的插件和规则，再通过 `agent_capability_catalog` 读取配置中显式登记的描述符，或在派发时使用 `capabilityIds` 引用目录、用 `grants` 传入自己选定的不可执行描述符。Worker 需要额外能力时，只能返回带当前轮 nonce 的严格控制块；MCP Core 将其转成 `capability_request` Doorbell，绝不会自动调用外部能力。主 Agent 通过 `agent_job_reply` 批准、拒绝、仅授权或接管，并在自己的工具环境中执行后返回脱敏结果。即使能力已预授权，每次实际请求仍要经过主 Agent 中介。只授权不扣次数，返回脱敏结果时才消耗一次授权。

**Work Buffer 与计划表**

使用可信项目的异步会话或工作流会在项目内惰性创建 `<project>/.agent-delegate/`。该目录自忽略，不依赖修改项目根 `.gitignore`。任务进行期间，目标、串讲/反串讲、说明文档、Coding/Review、反馈和验证产物保存在 `.agent-delegate/buffer/<sessionId>/`，主 Agent 可用 `agent_work_buffer` 查看或追加条目；Worker 不会获得文件系统权限，只会由 MCP Core 按当前 assignment 组装有预算的 Context Pack。`shared` 内容可共享，`assignment` 内容只给所属 Worker，`main` 内容仅主 Agent 可见。

需求对齐后，主 Agent 负责维护从派发到验收的计划表。异步派发时可在 `agent_job_start` 中传入 `plan`，让首轮 Worker 收到计划。后续用 `sessionId` 调 `agent_plan_update` 更新。计划内容对本次任务的所有 Worker 可见。状态固定使用 ✅ completed、⏳ pending、🔄 in_progress、👀 review、⚠️ blocked、❌ failed、⏭️ skipped。启用 Work Buffer 的九阶段工作流在进入 Coding 前必须存在非空计划表。工作流使用 `buffer.sessionId` 更新计划，联调通过后自动归档。异步任务要先处理待验收结果，再调用 `agent_work_finalize`。两者都先写入包含计划的精炼记录，再删除迭代缓存。报告写入失败时保留 Buffer。

## 为什么使用它

- **主 Agent 继续掌握控制权。** 规划、写文件、测试和最终选择都留在拥有项目上下文的 Agent 手里。
- **两边都能替换，不必重写。** 主客户端可以在 Codex、Claude Code、Gemini 和其他 MCP 客户端之间切换；Worker 可以通过订阅切换 Harness 或兼容 API 模型。
- **异步协作不丢记忆。** 1 对 N 后台任务、Doorbell 租约和项目内 Work Buffer 让长流程在上下文压缩后仍有可查询的计划、证据与产物。
- **能力权限可见且默认安全。** Worker 只能提出能力申请，主 Agent 决定并执行；默认授权为空，不存在隐式调用插件或 Skill 的路径。
- **任务不会悄悄跑偏。** 阶段、执行者、允许的判定、尝试次数、回退路径、产物摘要和评审门都以状态返回。
- **只发送明确内容。** 只有显式选择的 UTF-8 文件进入任务，并同时受当前订阅项目范围和 768 KiB 输入上限约束。

## 工作流始终可见

可选的开发流程把九个阶段归并为五个可评审的关卡：

| 关卡 | 参与方 | 必须产出 |
| --- | --- | --- |
| **需求与对齐** | 主 Agent + Worker | 需求串讲 → 反串讲 → 对齐后的验收条件 |
| **设计与评审** | 主 Agent + Worker | 简短说明文档，评审通过后才进入 Coding |
| **Coding 与 Review** | 主 Agent + Worker | 候选 unified diff，由主 Agent 独立审查后再应用 |
| **自验证** | 主 Agent | 实际命令、测试结果、证据与剩余风险 |
| **联调** | 主 Agent | 跨模块与回归确认 |

保持流程清晰的规则：

- 评审失败只能回到声明允许的上游阶段。
- 每个 Worker 阶段最多执行 **3 次**；失败也消耗次数，回退不会重置。
- 每次 run 最多进行 **24 次转换**。
- Worker 阶段拒绝客户端提交判定或证据。
- run 启动时锁定订阅、模型、任务与文件快照。
- 可信项目中的工作流会惰性打开 Work Buffer，并把阶段产物同步到缓存；文档评审通过、进入 Coding 前必须先用 `agent_plan_update` 建立非空计划表。
- 工作流完成、取消或过期时先生成含计划的记录，再清理迭代缓存。运行期限为 **24 小时**。只有启用了 Work Buffer 的工作流才保存接管所需的阶段信息。
- 大补丁建议按独立验收项缩小范围。Harness 默认报告上限为 8,192 tokens，草稿与补丁为 32,768 tokens。明确触顶会报 `OUTPUT_LIMIT` 并丢弃残缺结果。`TIMEOUT` 表示超时，`INCOMPLETE` 表示未确认正常结束，具体原因仍需核对。
- 上库转测与 DTS 暂时不在本版范围内。

完整转换表、数据结构、上下文图、顺序图和数据流图见 [低层设计 LLD](docs/lld.md)。

## 时间线数据流

<p align="center">
  <img src="docs/assets/dataflow-timeline.zh-CN.svg" alt="虚线时间线数据流：需求与 MCP 边界检查、Worker 执行、主 Agent 验收，以及交付、返工或接管。" width="100%">
</p>

顶部虚线表示时间推进，实线箭头表示阶段间的数据交接，青色虚线表示返工回路。返工时只带回具体反馈，继续使用同一 `taskId`、同一订阅与同一输入快照，不会静默切换模型或服务商。[低层设计](docs/lld.md) 同时保留可搜索的 Mermaid 数据流文本。

## 一分钟开始使用

1. 在项目目录中运行安装命令。
2. 重启 MCP 客户端并新建会话。
3. 让主 Agent 委派一个边界明确的任务，并自行验收结果。

同步单任务示例：

> 用 `agent_delegate` 读取 `LICENSE`，让 Worker 判断许可证类型；请先展示工具结果和你自己的验收依据，再决定是否接受。

异步并行示例：让主 Agent 用 `agent_job_start` 派发 1 至 N 个 assignment，用 `agent_plan_update` 写计划表，再用 `agent_job_wait` 处理 Doorbell；Worker 申请能力时主 Agent 亲自决定并执行。完成后调用 `agent_work_finalize` 生成精炼记录并清理缓存。

需要开发流程时，让主 Agent 从 `agent_workflow_start` 开始，按 `agent_workflow_step` 推进；在文档评审通过前调用 `agent_plan_update`，完成后工作流会生成记录并清理 Work Buffer。

## 安全边界

- Worker **没有工具**，不能修改文件、执行命令或再次委派。
- Worker 默认没有 Skill、MCP 或插件权限。能力描述只能来自主 Agent 显式配置或授权，实际执行永远留在主 Agent。
- API 密钥只保存在环境变量中，配置文件只记录变量名。
- 每个订阅拥有独立的项目白名单，切换订阅不会继承另一订阅的目录权限。
- 隐藏路径、符号链接、目录联接、硬链接、设备名、非 UTF-8、常见凭据格式和超限输入都会被拒绝。
- Chat Completions 只允许 HTTPS 或本机回环 HTTP，并拒绝重定向、工具调用、不完整答复和超大响应。
- 服务**不监听网络端口**，只通过本地 stdio 通信。
- `.agent-delegate/` 使用自忽略、真实路径校验、符号链接/目录联接拒绝、配额与结束清理；不会自动提交到 Git。
- 凭据规则只是降低误发风险，不能发现所有秘密、隐私或保密内容。发送前仍需确认材料有权交给所选服务商。

---

## 技术细节

这一部分说明实现与配置。理解用途和安装项目不需要先阅读这里。

| 层次 | 当前实现 |
| --- | --- |
| **运行时** | Node.js 22+、ESM、零运行时依赖 |
| **协议** | 本地 stdio MCP、十六个工具、无 HTTP 监听端口 |
| **模型后端** | DeepSeek Harness Desktop 适配器与 OpenAI 兼容 Chat Completions 适配器 |
| **路由** | 命名订阅、单一默认订阅、按任务显式选择、失败不静默切换 |
| **异步调度** | 1 对 1 / 1 对 N Session、后台 Job、全局与单会话并发上限、Doorbell 租约与通用评分 |
| **能力权限** | 默认空授权、配置目录描述符、Worker 控制协议申请、主 Agent 中介执行与幂等回复 |
| **工作记忆** | `.agent-delegate/` Work Buffer、按 assignment 隔离的 Context Pack、计划表、最终报告与清理 |
| **工作流** | 九阶段、Worker 每阶段最多三次、最多 24 次转换、24 小时内存状态 |
| **安装与质量门** | GitHub Release ZIP、SHA-256 校验、PowerShell 5.1/7 安装器、离线握手、Linux/Windows CI、Markdown 隐私扫描 |
| **分发** | MIT 许可证、公开 GitHub 仓库、Linux/Windows 与 Node.js 22/24 CI |

### MCP 工具

| 工具 | 用途 |
| --- | --- |
| `agent_status` | 查看订阅与就绪状态；`live=true` 执行一次小额计费算术自检。 |
| `agent_delegate` | 单次委派，输出 `report`、`draft` 或 `patch`。 |
| `agent_revise` | 固定订阅和输入快照，对同一任务返工。 |
| `agent_workflow_start` | 启动九阶段开发流程，锁定路由与输入。 |
| `agent_workflow_step` | 提交主阶段判定，或执行当前 Worker 阶段。 |
| `agent_workflow_status` | 查看阶段、尝试次数、产物和转换历史。 |
| `agent_workflow_cancel` | 取消空闲 run；在途任务使用 MCP 取消通知。 |
| `agent_job_start` | 启动含 1 至 8 个 assignment 的异步 Session，锁定每条路由、快照和能力。 |
| `agent_job_status` | 查看 Session、Job、Doorbell、计划与 Work Buffer 摘要。 |
| `agent_job_wait` | 长轮询领取 Doorbell 事件，并按当前 focus 返回通用评分与处理建议。 |
| `agent_job_reply` | 幂等回复问题、审批/拒绝能力、验收/返工结果、重试失败或接管。 |
| `agent_job_cancel` | 取消单个 assignment 或整个 Session，并关闭待处理 Doorbell。 |
| `agent_capability_catalog` | 只读返回配置中显式登记的 Skill/MCP/插件描述符。 |
| `agent_work_buffer` | 查看、读取或追加条目，按可信项目发现并接管未完成的会话。 |
| `agent_plan_update` | 创建或替换带 ✅/⏳/🔄/👀/⚠️/❌/⏭️ 状态的计划表。 |
| `agent_work_finalize` | 写入含计划表的精炼记录，然后清理迭代缓存。 |

### 最小订阅结构

```json
{
  "capabilities": [
    {
      "id": "figma.inspect",
      "kind": "mcp",
      "label": "Figma inspection",
      "description": "Read selected node bounds and styles",
      "maxCalls": 2
    }
  ],
  "defaultProfile": "desktop",
  "profiles": {
    "desktop": {
      "type": "harness",
      "model": "deepseek-flash",
      "dshCmd": "C:/Applications/DeepSeekHarness/dsh.cmd",
      "projects": ["D:/Project/Example"],
      "defaultProject": "D:/Project/Example"
    },
    "api": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-flash",
      "projects": ["D:/Project/Example"]
    }
  }
}
```

完整字段、预设与错误处理见 [配置说明](docs/configuration.md)。<br>
Codex、Claude Code、Gemini CLI 与通用 stdio 客户端接入见 [客户端接入](docs/clients.md)。

### 项目文档

- [低层设计与三张图](docs/lld.md)
- [架构与扩展接口](docs/architecture.md)
- [安装与订阅配置](docs/configuration.md)
- [客户端接入](docs/clients.md)
- [路线图与兼容策略](docs/roadmap.md)
- [设计规范](docs/design-guidelines.md)
- [v2.2.0 需求与发布验收清单](docs/releases/v2.2.0.md)
- [v2.3.0 需求与发布验收清单](docs/releases/v2.3.0.md)
- [重启接管、Doorbell 与长任务验收](docs/audit-recovery.md)
- [2.1 审核与验证记录](docs/audit-v2.1.md)
- [安全说明](SECURITY.md) · [变更日志](CHANGELOG.md)

### 当前边界

- 订阅选择保持显式，不自动按优先级或额度切换。
- 重启接管仅适用于此版本新写入的、未过期的本机记录。需要原系统用户、原项目及全部原订阅和模型仍获授权。旧版缓存保留供人工检查。无 Buffer 的工作流和同步返工仍只在原进程有效。
- 一个工作流 run 仍锁定一个 Worker 订阅；1 对 N 异步 Session 可为每个 assignment 分别锁定订阅和模型。
- Worker 不会直接执行 Skill、MCP 或插件，所有能力都经主 Agent 中介。
- Harness 适配器面向 Windows DeepSeek Harness Desktop。
- Chat Completions 使用非流式 `/chat/completions` 与 `max_tokens`。
- 上库转测、DTS、流式输出和持久队列仍在路线图中。
- 本版通过 GitHub Release 分发，没有发布到 npm。
- Token 与额度的节省程度取决于任务大小和复核工作量，本项目不承诺固定节省比例。

## 维护规则

- 每次更新 README 必须同时修改 `README.md`（默认中文）与 `README.en.md`（英文）；只更新一侧视为未完成。
- 涉及页面、布局、图表、图标或视觉设计的更新，必须参考 **Figma、Canvas（canvas-design）、Canva 与 Apple Human Interface Guidelines（Apple Design）**；工具不可用时须如实记录阻碍，不能声称已经使用。
- README 双语检查会验证语言切换、命令块一致性、设计规则引用与本地素材链接。
- 每次提交前运行 `node scripts/check-privacy.mjs`，检查全部 Markdown 中是否混入个人绝对路径、邮箱、手机号、服务令牌或凭据；本地工作纪要与 `.agent-delegate/` 不上传 Git。

## 许可证

[MIT](LICENSE)
