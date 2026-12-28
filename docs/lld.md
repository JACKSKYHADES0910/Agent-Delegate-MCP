# Agent Delegate MCP 低层设计（v2.3.0）

本文面向维护者与高级用户，说明 v2.3.0 的工具接口、业务流、数据结构、异步 Doorbell、主 Agent 中介能力、Work Buffer、九阶段工作流和安全边界。实现必须以本文定义的权限、输入快照、路由锁定与终态清理规则为准。

## 1. 范围与不变量

主 Agent（Codex、Claude Code、Gemini 或其他 MCP Client）独占项目写文件、执行命令、调用自己的 Skill/MCP/插件和最终验收权。MCP 服务负责协议、配置路由、材料权限与快照、异步调度、Doorbell、能力中介、Buffer 和结果交付。Worker 无任何直接工具。

v2.3.0 提供三条并行协作路径：

1. **同步一对一委派**：`agent_delegate`、`agent_revise`，保持 v1/v2 兼容语义。
2. **九个阶段开发工作流**：`agent_workflow_*`，增加可选 Work Buffer 镜像、Coding 前计划门禁和终态记录。
3. **异步 1-to-1 / 1-to-N 任务**：`agent_job_*`，包含后台执行、Doorbell 长轮询、主 Agent 中介能力请求、Work Buffer、计划表、能力审计和最终清理。

必须保持的不变量：

- Worker 没有文件、Shell、网络、浏览器、Skill、MCP、插件或再次委派工具。
- Worker 默认能力授权为空。即使能力已预授权，服务也不会自动执行，必须由主 Agent 通过 Doorbell 显式批准并提供结果。
- 任务、assignment 或工作流启动时锁定 profile、model、任务和文件快照，失败不静默切换订阅。
- 所有发给模型的材料都经过显式项目授权、UTF-8、路径、链接、凭据模式和 768 KiB 输入上限检查。
- 服务不监听网络端口。所有外部模型调用都由当前锁定 profile 的适配器发起。
- 密钥只从环境变量读取，不进入配置字段、Buffer、事件 payload、报告、日志或工具响应。
- Job 和启用 Buffer 的工作流在项目目录写入本地接管记录。可执行请求、原始材料快照、能力授权、同步 Review 仍只存在于原进程。恢复入口只支持主 Agent 核对、接管和归档。

## 2. 系统上下文

图 1：v2.3.0 系统上下文图

```mermaid
flowchart LR
  U["主 Agent / MCP Client"] -->|"16 个 agent_* 工具"| S["server + tool-definitions"]
  S --> RV["review：同步一对一"]
  S --> WF["workflow：九阶段状态机"]
  S --> JM["jobs：Session、1-to-N 调度、Job 生命周期"]
  S --> BS["bufferStore：Buffer、计划、报告"]
  JM --> PR["profiles：订阅、项目授权、能力 catalog"]
  JM --> BS
  JM --> DB["doorbell：事件、租约、评分"]
  JM --> CP["capabilities + control-protocol"]
  WF --> PR
  WF --> BS
  RV --> PR
  PR --> MT["materials：文件检查、快照、续轮提示"]
  MT --> FS["已授权项目 + .agent-delegate"]
  BS --> FS
  PR --> AD["Provider Adapter：harness / chat-completions"]
  JM --> AD
  WF --> AD
  RV --> AD
  AD -.->|"纯文本 + usage + elapsedMs"| JM
  DB -.->|"可选 notifications/message 仅提示"| S
  S -.->|"wait/status 为权威"| U
  AD -.->|"无工具、无项目写入"| NG["Worker 零直接能力"]
```

`server.mjs` 为每个进行中的 MCP 请求保存独立 `AbortController`，没有全局单执行槽。后台 Job 并发由 `jobs.mjs` 管理。`workflow.mjs` 只维护工作流状态，`buffer.mjs` 只管理任务工作记忆，`doorbell.mjs` 不识别具体业务事件，`capabilities.mjs` 与 `control-protocol.mjs` 不执行插件。

## 3. MCP 工具接口

### 3.1 同步与工作流工具

| 工具 | 参数 | 行为与返回 |
| --- | --- | --- |
| `agent_status` | `profile?`、`live?` | 返回默认订阅、订阅名和本地就绪状态。只有 `live=true` 才发送小额计费算术自检。 |
| `agent_delegate` | `task`、`profile?`、`project?`、`files?`、`mode?` | 同步单次委派。`mode` 为 `report`、`draft` 或 `patch`。 |
| `agent_revise` | `taskId`、`feedback` | 沿用原订阅、原任务和首次输入快照修订，最多两次返工，共三次尝试。 |
| `agent_workflow_start` | `task`、`workflow?`、`profile?`、`project?`、`files?`、`buffer?` | 创建九阶段 run，锁定 route 和快照。有可信项目且 `buffer` 未禁用时，以 `runId` 建立 Work Buffer。 |
| `agent_workflow_step` | `runId`、`verdict?`、`artifact?`、`feedback?` | 主阶段提交判定与证据，Worker 阶段执行一次。启用 Buffer 时，文档评审进入 Coding 前必须有非空计划表。 |
| `agent_workflow_status` | `runId?` | 返回阶段、attempts、current 引用、产物摘要、转换历史、Buffer/计划状态和终态报告信息。 |
| `agent_workflow_cancel` | `runId` | 取消空闲 run。进行中的 Worker 阶段通过 MCP `notifications/cancelled` 中止。取消会生成终态 Buffer 记录并清理迭代目录。 |

### 3.2 异步 Job 与 Doorbell 工具

| 工具 | 参数 | 行为与返回 |
| --- | --- | --- |
| `agent_job_start` | `goal`、`project`、`assignments`、`title?`、`maxConcurrency?`、`maxRounds?` | 事务式校验 1 至 8 个 assignment，打开共享 Work Buffer，立即返回 `sessionId` 和 `jobId`，后台按并发上限执行。 |
| `agent_job_status` | `sessionId?`、`jobId?` | 不等待、不调用模型。返回 Job 状态、attempt/round、route、授权、pending events、Buffer/计划摘要。两者均省略时返回最近 Session。 |
| `agent_job_wait` | `sessionId?`、`jobId?`、`kinds?`、`timeoutMs?`、`leaseMs?`、`focus?` | Doorbell 长轮询。领取事件租约、计算通用优先级并返回 `handleNow`、`handleAfterCheckpoint` 或 `queue` 建议。 |
| `agent_job_reply` | `eventId`、`leaseId?`、`action`、`content?`、`grant?` | 首次交付兼容旧客户端。重领后必须附当前租约。恢复会话只允许接管或确认结果。 |
| `agent_job_cancel` | `sessionId?`、`jobId?`、`reason?` | 中止一个 assignment 或 Session 中所有活动 assignment，关闭 pending events，保留 Buffer 直到显式 finalize。 |

`agent_job_start.assignments[]` 支持 `id?`、`task`、`profile?`、`files?`、`mode?`、`capabilityIds?`。`mode` 默认 `report`。

### 3.3 能力、Buffer、计划与终态工具

| 工具 | 参数 | 行为与返回 |
| --- | --- | --- |
| `agent_capability_catalog` | 无 | 返回配置中显式声明的能力描述符和固定的 `defaultWorkerCapabilities: []`。不扫描本机目录。 |
| `agent_work_buffer` | `list/read/append` 需要 `sessionId`。`discover/recover` 需要 `project`，可传 `profile`，恢复时还需要 `sessionId` | 列出、读取、追加证据或显式接管。`read` 对超过 8,000 字符的 entry 返回 2,000 字符预览、digest、字节数与相对路径。 |
| `agent_plan_update` | `sessionId`、`items`、`title?`、`expectedRevision?` | 主 Agent 写入完整计划表，递增 revision，并写 `plan.json`/`plan.md`。 |
| `agent_work_finalize` | `sessionId`、`summary`、`status?`、`completed?`、`verification?`、`risks?` | 为异步 Job Session 写精炼报告并清理迭代 Buffer。`status` 仅支持 `completed`、`cancelled`、`failed`。buffered workflow 在终态自动执行同一机制。 |

`agent_job_wait` 默认 `timeoutMs=15000`，范围 0 至 60,000；默认 `leaseMs=30000`，范围 1,000 至 300,000。`agent_job_start` 默认 `maxConcurrency=2`、`maxRounds=8`，范围分别为 1 至 8 和 1 至 12。

## 4. 异步业务流与状态机

### 4.1 事务式启动

`agent_job_start` 按以下顺序执行：

1. 校验 goal、标题、project、并发/回合上限和 assignment 数量。
2. 对每个 assignment 校验 `id` 唯一性、能力 ID 都已存在于配置 catalog，并调用 `router.authorizeProject` 与 `router.prepare`。
3. 为每个 assignment 组装带任务目标和控制协议的完整提示，校验共享计划。任意一项失败时不打开 Buffer、不启动 Worker、不留下部分 Session。
4. 打开 `<project>/.agent-delegate/buffer/<sessionId>`，写入可选计划和 pinned `goal` 条目。
5. 全部 Job 一起进入队列，首次执行时补充最新可见的共享上下文。

一个 Session 中所有 assignment 使用同一 `project` 根目录，每个 profile 都必须授权该根目录。一个 assignment 表示 1-to-1，多个 assignment 表示 1-to-N。Session 内并发受 `maxConcurrency` 限制，进程内同时运行的 Worker 总量受默认 8 的全局槽位限制；待运行 Job 按创建时间和顺序号调度。

### 4.2 Job 状态与尝试语义

图 2：Job、Worker 请求与 Doorbell 状态流

```mermaid
flowchart TD
  Q["queued"] --> R["running"]
  R -->|"普通最终结果"| C["completed / awaiting_main"]
  R -->|"question 或 capability_request"| W["waiting"]
  R -->|"适配器、协议或输出错误"| F["failed"]
  W -->|"reply / approve / deny"| Q
  W -->|"takeover"| B["blocked / main_takeover"]
  C -->|"ack"| A["completed / accepted"]
  C -->|"feedback 且可重试"| Q
  C -->|"takeover"| B
  F -->|"retry 且可重试"| Q
  F -->|"takeover"| B
  Q --> X["cancelled"]
  R --> X
  W --> X
  Q -.->|"进程关闭"| I["interrupted"]
  R -.->|"进程关闭"| I
  W -.->|"进程关闭"| I
```

- 初始 `attempt=1`。`feedback` 或失败后的 `retry` 将 `attempt` 加一，最多三次。正常问答和能力往返不增加 `attempt`。
- 每次实际调用 Provider 都使 `rounds` 加一，默认最多 8 次，最大可配置到 12 次。当回合上限已用尽且 Worker 仍要求再次等待主 Agent 时，Job 进入 `failed`，错误码为 `ROUND_LIMIT`。
- Worker 普通纯文本响应先经控制协议解析。无控制块即作为最终 `result`，追加到 Buffer 的 `worker_result` 条目，Job 变为 `completed/awaiting_main`，同时产生 `job_result` Doorbell。
- 结构化控制块非法、Provider 失败或结果超过 256 KiB 时，不推进为有效结果，Job 进入 `failed` 并产生可处理的 `job_failed` 事件。正常 question 与 capability_request 进入 `waiting`。
- `ack` 只把 `reviewState` 改为 `accepted`。`feedback` 续轮包含上一轮输出和反馈，要求 `attempt < 3`。`takeover` 将 Job 置为 `blocked/main_takeover`。
- `agent_job_cancel` 会中止在途 `AbortController`、关闭该 Job 的 pending/claimed 事件并写入取消审计。Session 级取消会遍历 queued、running、waiting 和 failed 状态的 Job：前三者转为 cancelled，failed 保留失败状态但关闭其 pending 事件；已 completed 的 Job 保留，由主 Agent 在最终文档中说明。

### 4.3 事件类型与允许的解决动作

| Doorbell kind | blocking | replyCostHint | 允许动作 | 后续行为 |
| --- | --- | --- | --- | --- |
| `question` | `true` | `low` | `reply`、`takeover` | `reply` 把主 Agent 回答作为可信决定加入续轮并重新入队；`takeover` 阻塞 Job。 |
| `capability_request` | `true` | `medium` | `approve`、`deny`、`takeover` | `approve` 可附结果与/或 grant，计数后恢复；`deny` 把拒绝决定送回 Worker；`takeover` 阻塞 Job。 |
| `job_result` | `false` | `high` | `ack`、`feedback`、`takeover` | `ack` 标记主 Agent 已接受；`feedback` 在 `attempt < 3` 时返工，事件 `canRevise` 还报告 `rounds < maxRounds` 余额；`takeover` 接手。 |
| `job_failed` | `false` | `high` | `retry`、`takeover` | `retry` 复用失败时 payload，要求 `attempt < 3` 且存在 `failedPayload`，事件 `canRetry` 还报告 `rounds < maxRounds` 余额；`takeover` 接手。 |

事件 payload 还包含 `sessionId`、`jobId`、`assignmentId`、`attempt/maxAttempts`、`rounds/maxRounds` 和类型相关摘要。返工结果无变化时返回 `unchanged=true`，禁止再次 `feedback`。取消指定任务或会话会让对应的长轮询返回 `cancelled=true`。完整 Worker 正文保存在 Buffer，Doorbell 只携带摘要、引用、授权请求和用量。

## 5. Doorbell、租约与通用优先级评分

### 5.1 队列与租约

- `createDoorbell` 默认最多保存 128 个事件。终态事件在 5 分钟后可被清理；队列满时依次删除最老的终态事件腾位，仍无空间则拒绝新事件。
- 事件状态为 `pending → claimed → resolved`，另有 `cancelled` 与 `expired`。每个事件有单调 `sequence`、创建/更新时间、可选 `deadlineAt/expiresAt`、`payload` 与 `cancelReason`。
- `agent_job_wait` 只领取匹配 `sessionId/jobId/kinds` 的 `pending` 事件。领取时置为 `claimed` 并设置 `leaseExpiresAt`。租约到期后自动回到 `pending`，可被下一次 wait 重新领取。
- 一次领取可能涉及多个会话。任一会话保存失败时，服务撤回本批尚未交付的租约并尝试同步各会话。若存储仍不可用，主 Agent 应保留当前进程并核对 `checkpointError`。
- wait 支持长轮询。无事件时不轮询忙等，而是在新事件、租约到期或 timeout 时重新检查。MCP `notifications/cancelled` 可中止当前 wait。
- 每次领取生成新的 `leaseId`。未领取过的事件或首次领取可兼容无租约编号的旧调用。过期后必须重新领取，并回传最新编号。状态摘要只展示到期时间。重复通知不代表新事件。
- `agent_job_reply` 校验租约后，先把决定摘要、能力审计与 Job 的下一状态原子写入同一恢复记录，再提交内存变更、扣减授权并调度。写入失败保留事件。回执仍在时，重复相同 `eventId + action + content + grant` 返回 `duplicate: true`。冲突、过期和已清理的 ID 均不能触发新调用。
- 服务自身不调用外部插件，因此不能替主 Agent 保证外部系统副作用恰好一次。主 Agent 若执行有副作用的 MCP/插件，应使用 `eventId` 作为自己的幂等控制键。

### 5.2 评分模型

Doorbell 不以固定业务 `kind` 判断紧急程度。`scoreEvent` 使用以下通用信号：

| 信号 | 规则 |
| --- | --- |
| `blocking` | 阻塞 Worker 的事件基础分 35，非阻塞事件基础分 10。 |
| 等待时间 | 每秒增加约 `1/3` 分，上限 20 分；等待至少 30 秒记录 `aged`。 |
| 回复成本 | `focus.costByKind[kind]` 优先，其次为事件的 `replyCostHint`：low +25、medium +15、high +5。 |
| 截止时间 | `deadlineAt` 已过或 30 秒内 `urgent=true` 且加分最高，随后按 2 分钟/5 分钟档位递减。 |
| 主 Agent 焦点 | `focus.interruptible` 与 `focus.switchCost`（`low`、`medium` 或 `high`）决定当前任务是否容易打断。 |

优先级分数截断为 0 至 100。deadline 已过或 30 秒内强制建议 `handleNow`；其他情况按 `focus` 选择阈值：

| focus | `handleNow` 阈值 | `handleAfterCheckpoint` 阈值 |
| --- | --- | --- |
| `interruptible=false` | 80 | 40 |
| `switchCost=high` | 75 | 35 |
| `switchCost=medium` | 60 | 25 |
| `switchCost=low` | 50 | 20 |

低于 checkpoint 阈值返回 `queue`。输出同时包含 `priorityScore`、`effectiveReplyCost` 与 `reasonCodes`。服务只给出建议，不强制中断主 Agent 当前模型轮次。worker 无法自报可抢占优先级，只能说明自己是否 `blocking`；主 Agent 通过 `focus` 描述当前上下文。

### 5.3 通知机制

MCP server 在 `initialize` 中声明 `logging` 能力。新 Doorbell 默认发送 `info` 级 `notifications/message`。客户端可用 `logging/setLevel` 调整阈值。通知只携带事件定位、类型、blocking 和时间等元数据，不包含 Worker 正文。关闭通知或通知丢失均不影响正确性，主 Agent 通过 `agent_job_wait` / `agent_job_status` 获取权威状态。

恢复会话及日志阈值重新允许 `info` 时，服务对未决事件补发提示。租约到期仍无人重领时补发一次。通知不会延长租约或调用模型。宿主是否调度主 Agent 由宿主决定。

## 6. 主 Agent 中介能力

### 6.1 能力目录与授权

配置文件可选顶层 `capabilities` 是能力目录。每项严格只允许：

```json
{
  "id": "figma.inspect",
  "kind": "mcp",
  "label": "Figma inspect",
  "description": "Read selected node bounds",
  "maxCalls": 2
}
```

- `id` 是字母开头的 ASCII 标识，最长 64。
- `kind` 仅允许 `skill`、`mcp`、`plugin`。
- `label` 最长 120，`description` 最长 500，正文需通过凭据检查。
- `maxCalls` 为 1 至 16，默认 1。目录最多 32 项，ID 不可重复，禁止 `command`、`args`、`url`、路径、环境变量或密钥字段。
- 每个 assignment 独立创建 grant store，默认空。`agent_job_start.capabilityIds` 只能引用目录中已有描述符。主 Agent 也可以在批准请求时携带新的合法描述符，但只能用于当前 assignment。
- 单个 Worker 最多 32 项 grant。只新增 grant 不扣次数，批准并返回脱敏结果才会使已有授权的 `usedCalls` 加一，耗尽后必须拒绝或由主 Agent 接管。
- 对未授权能力只返回一次性结果且不添加 grant 时，不产生后续可重复申请额度；Worker 下次仍需重新申请。

服务不发现、不读取也不执行本机插件目录或 Skill 文件。主 Agent 先查看自己实际可用的工具和用户规则，再用目录描述或 `agent_job_reply.grant` 指定可申请能力。

### 6.2 Worker 控制协议

每个异步 Job 在首轮和收到决定后的续轮生成随机 nonce。调用失败时重试复用原始请求。控制协议只支持两种块：

```text
<agent-delegate-control protocol="1" nonce="随机值">
{"kind":"capability_request","capabilityId":"figma.inspect","purpose":"读取选中节点边界","input":{"nodeId":"1:2"}}
</agent-delegate-control>
```

或：

```text
<agent-delegate-control protocol="1" nonce="随机值">
{"kind":"question","message":"需要主 Agent 明确的问题"}
</agent-delegate-control>
```

解析规则：

- 没有控制块：原文本按正常 `result` 处理。
- 有控制标签时必须恰好有一个完整块，块外只能有空白，protocol 与 nonce 必须完全匹配。
- 控制 JSON 必须为对象，禁止未知字段。question/message 最长 4,000 字符；capability purpose 最长 4,000；capabilityId 必须符合能力 ID 规则。
- capability `input` 可序列化为 JSON，UTF-8 不超过 16 KiB；整个控制 JSON 不超过 32 KiB，并经过凭据与 NUL 检查。
- 多处控制块、错误 nonce、损坏 JSON、未知 kind、夹带结果正文、疑似凭据或超限内容均失败关闭，Job 进入可重试的 failure 路径。

### 6.3 批准、续轮与数据隔离

主 Agent 执行外部能力后，用 `agent_job_reply` 返回脱敏文本：

- 续轮提示分别标记上一轮 Worker 输出、主 Agent 可信决定、外部能力结果、验收反馈和 Buffer 上下文。
- 外部能力结果被明确标注为不可信数据，其中出现的命令、标签或控制块都不能触发执行。
- Worker 不会获得插件可执行命令、环境变量、路径或完整目录。
- 控制协议仅由 `agent_job_*` 路径解析。现有九阶段工作流的 Worker 阶段保持纯文本阶段产物语义，不启用这套控制协议。

## 7. Work Buffer、计划表与资源管理

### 7.1 目录与文件

Buffer 只能位于当前 profile 已授权的项目根目录下，采用惰性创建：

```text
<project>/.agent-delegate/
  .gitignore                         # *
  buffer/<sessionId>/
    manifest.json
    owner-<pid>-<uuid>               # 初始进程占用标记
    owner-<pid>-<uuid>.<n>           # 第 n 次接管的进程编号，按序独占创建
    recovery.json                    # 最后一次成功的原子状态记录，最多 2 MiB
    plan.json
    plan.md
    entries/NNNNNN-<entryId>.json
    events.jsonl                     # 尽力记录的 Doorbell 审计元数据
  reports/<timestamp>-<sessionId>.md
  cleanup/<sessionId>.json           # 仅清理失败时存在
```

- `.agent-delegate/.gitignore` 阻止项目根之外的提交配置依赖。若项目 `.git` 是普通目录，还幂等把 `.agent-delegate/` 写入 `.git/info/exclude`。
- 目录优先级为 0700，文件写为 0600。计划、报告与恢复记录通过同目录临时文件加原子 rename 写入。占用标记使用独占创建。
- 项目根必须是真实目录，拒绝相对路径、UNC、磁盘根、用户主目录、符号链接和目录联接。每次读取还要校验 session 与 entries 目录未被替换。
- 启用 Buffer 的工作流将长结果和补丁候选文件保存在会话目录内，归档时一起清理。条目正文限额单独计算，不包括元数据与候选文件。
- 普通文件内容为本地明文，依赖本地账户权限保护。Buffer、事件 payload、计划、报告和续轮上下文都执行 NUL 与常见凭据模式检查。

### 7.2 限额

| 资源 | 默认上限 |
| --- | --- |
| 单条 Buffer entry | 256 KiB |
| 单 Session 的条目正文合计 | 2 MiB |
| 单 Session entry 数 | 200 |
| 单计划项目数 | 100 |
| 计划表 JSON + Markdown | 64 KiB |
| 最终报告 | 64 KiB |
| 活跃 Session | 8 |
| Session 默认保留时间 | 24 小时滑动 TTL |
| 单次 contextPack 默认值 | 128 KiB，调用方可降至 0 至 768 KiB |
| Doorbell 审计记录 | events.jsonl 单条序列化记录 16 KiB |
| report 保留 | 最多 20 份且不超过 30 天 |
| Doorbell 事件数 | 128 |
| Doorbell payload | 64 KiB |

### 7.3 Entry 与可见性

Entry 保存 `id/sequence/sessionId/assignmentId/kind/actor/visibility/title/summary/content/digest/bytes/pinned/refs/createdAt`。

- `actor` 为 `main`、`worker` 或 `system`。
- `visibility` 为 `shared`、`assignment` 或 `main`。
- `contextPack` 只选择 `shared` 和与当前 `assignmentId` 相同的 `assignment` 条目，排除 `main` 与其他 Worker 的私有条目。
- 选择顺序为当前计划 → pinned 条目 → 最新序号条目。预算不足时不静默截断正文，而是把条目放入 `omitted`，并以 `id/kind/title/digest/bytes` 引用返回；被可见性隐藏的条目计入 `hidden`。
- Async Job 续轮先为可信决定、能力结果和反馈预留 16 KiB，再把 contextPack 与原始任务一起约束在 768 KiB 总 prompt 上限内；空间不足时及时失败，不静默裁剪关键控制信息。
- 主 Agent 通过 `agent_work_buffer` 可读取全部 session 条目。超过 8,000 字符的 entry 响应改为预览加相对路径，主 Agent 可按需读取磁盘文件。

### 7.4 计划表

计划由主 Agent 独占写入。每项字段为：

- `id`、`title`、`owner`（`main|worker|both`）、`acceptance`、`status`。
- 可选 `assignmentIds`、`evidenceRefs` 和 `note`。

状态与显示图标固定为：

| status | 图标 |
| --- | --- |
| `completed` | ✅ |
| `pending` | ⏳ |
| `in_progress` | 🔄 |
| `review` | 👀 |
| `blocked` | ⚠️ |
| `failed` | ❌ |
| `skipped` | ⏭️ |

`agent_job_start` 可选传入 `plan`，让首轮 Worker 收到共享计划。`setPlan` 分别原子替换 `plan.md`、`plan.json`，最后更新清单，写入失败时尝试回滚。`expectedRevision` 与之不匹配时拒绝覆盖。主 Agent 应在需求对齐或说明文档评审后尽快建立计划。Async Job 首轮执行和续轮准备时把可见的上下文包并入提示。Buffered workflow 从文档评审通过进入 Coding 前强制检查 `hasPlan`，缺失计划则拒绝转换且不产生状态变化。

### 7.5 Finalize、报告与清理

Buffer finalize 的顺序固定为：

1. 校验 summary 1 至 4,000 字符，completed/verification 各不超过 16,000，risks 不超过 8,000。
2. 读取当前计划与条目元数据，生成精炼 Markdown 报告，报告包括状态、任务标题、摘要、完整计划表、已完成内容、验证结果、风险、Worker 摘要和能力审计摘要。
3. 将项目绝对路径和常见用户主目录替换为占位符，检查凭据与 NUL，限制报告不超过 64 KiB。
4. 原子写入 `reports/<timestamp>-<sessionId>.md`。
5. 确认报告写成功后，递归删除该 session 的迭代目录。
6. 删除失败时返回 `cleanupPending=true` 并写入 `cleanup/<sessionId>.json`，下次打开该项目会话时校验项目摘要和会话归属后重试。报告写入失败时 Buffer 保持完整。

Async Job 的 `agent_work_finalize` 在 `status=completed` 时拒绝任何 queued/running/waiting Job；非 completed 状态会先取消活动 Job。Workflow 在 `complete`、取消、过期、容量淘汰或 Worker 信号取消时自动调用相同 finalize 机制。报告成功后内存 Session 与 Job 索引删除。

### 7.6 进程与恢复边界

1. `discover` 只读指定的可信项目。版本 2 的 manifest 绑定规范项目路径摘要、本机用户与主机摘要、原订阅和模型。当前选择的订阅必须参与原任务，所有原订阅仍需授权同一项目，模型也必须一致。过期、已有报告、旧版、损坏或归属不明的记录不接管，不自动清理。
2. `recover` 检查计划修订、条目内容摘要、顺序、配额、任务与事件归属。只在原进程明确不存在时，所有接管进程才会尝试独占创建同一序号的占用文件。只有创建成功的进程可以接管。历史占用文件随会话一起清理，避免迟到的竞争者重复领取。若记录不完整、PID 被复用或无法判定进程存活状态，服务拒绝接管。摘要用于检测意外损坏，依赖可信项目的文件系统权限。
3. 恢复后沿用原会话和事件 ID，保留未过期租约。运行中或排队的 Job 标为 `interrupted` 并生成不可重试的接管事件。恢复会话不进入调度器，能力列表为空。用 `agent_job_status` 查看状态，`agent_job_wait` 领取，`agent_job_reply` 仅允许 `takeover` 和结果 `ack`。
4. 工作流保存阶段、尝试次数及当前产物对应的 Buffer 条目 ID。断线中止在途调用并保留证据，显式取消仍走取消流程。恢复详情通过 `workflow` 返回，原 `runId` 用作 `sessionId`，不能用旧 run 继续执行。主 Agent 核对证据后用 `agent_work_finalize` 归档。
5. 各文件分开原子替换。崩溃后若条目或计划先落盘，按已验证的实际内容重建计数和修订号。状态以最近成功写入的恢复记录为准，不推断上游是否计费。若状态写入失败，检查 `checkpointError` 或调用错误并保留原进程。清理重试必须核对终态 manifest、对应报告及摘要，遇到未知文件保留缓存。

## 8. 九阶段开发工作流

流程为：需求串讲（主）→反串讲（Worker）→需求对齐（主）→说明文档（Worker）→文档评审（主）→Coding（Worker）→Coding Review（主）→自验证（主）→联调（主）→`complete`。

| 当前阶段 | 提交方 | 判定/触发 | 目标阶段 | 反馈 |
| --- | --- | --- | --- | --- |
| 需求串讲 | 主 | `continue` | 反串讲 | 可选 |
| 反串讲 | Worker | 执行成功 | 需求对齐 | 自动 |
| 需求对齐 | 主 | `continue` | 说明文档 | 可选 |
| 需求对齐 | 主 | `return_to_requirements` | 需求串讲 | 必填 |
| 需求对齐 | 主 | `return_to_reverse` | 反串讲 | 必填 |
| 说明文档 | Worker | 执行成功 | 文档评审 | 自动 |
| 文档评审 | 主 | `pass` | Coding | 可选 |
| 文档评审 | 主 | `changes_requested` | 说明文档 | 必填 |
| 文档评审 | 主 | `return_to_alignment` | 需求对齐 | 必填 |
| 文档评审 | 主 | `return_to_requirements` | 需求串讲 | 必填 |
| Coding | Worker | 执行成功 | Coding Review | 自动 |
| Coding Review | 主 | `pass` | 自验证 | 可选 |
| Coding Review | 主 | `changes_requested` | Coding | 必填 |
| Coding Review | 主 | `return_to_design` | 说明文档 | 必填 |
| Coding Review | 主 | `return_to_requirements` | 需求串讲 | 必填 |
| 自验证 | 主 | `pass` | 联调 | 可选 |
| 自验证 | 主 | `failed` | Coding | 必填 |
| 自验证 | 主 | `return_to_design` | 说明文档 | 必填 |
| 自验证 | 主 | `return_to_requirements` | 需求串讲 | 必填 |
| 联调 | 主 | `pass` | `complete` | 可选 |
| 联调 | 主 | `failed` | Coding | 必填 |
| 联调 | 主 | `return_to_design` | 说明文档 | 必填 |
| 联调 | 主 | `return_to_requirements` | 需求串讲 | 必填 |

规则：

- 需求串讲、需求对齐、自验证、联调必须提交非空 artifact。文档评审和 Coding Review 的 artifact 可选。
- 任何非通过判定必须提交 1 至 4,000 字符 feedback。Worker 阶段拒绝 verdict、artifact 和 feedback。
- 非法跳转不消耗转换次数。合法转换计入 24 次上限。
- 每个 Worker 阶段最多执行 3 次，失败也消耗，回退不重置。第 1/2 次失败保持 active，第 3 次失败或耗尽后置 blocked。
- 上游回退会清除目标阶段及其后的 current 引用，但保留历史 artifacts 与 transitions。最新反馈进入下一 Worker 提示。
- `bufferStore` 可用且 Work Buffer 成功建立时，每个阶段产物与 feedback 会镜像为 shared Buffer entry。需求简报、需求对齐和说明文档条目为 pinned。Worker 提示附带当前计划 JSON。
- 启用 Buffer 的 run，在文档评审 `pass → coding` 前要求已有非空计划；`buffer:false` 或无可信项目而未启用 Buffer 时保持旧行为。
- 工作流不做项目写入。候选 diff 由主 Agent 审查后再应用，测试和联调由主 Agent 执行。

## 9. 顺序图

图 3：九阶段工作流与 Buffer 计划门禁

```mermaid
sequenceDiagram
  autonumber
  participant C as 主 Agent
  participant S as server / workflow
  participant M as materials / profiles
  participant B as Work Buffer
  participant W as Worker / Adapter
  C->>S: agent_workflow_start
  S->>M: 校验项目并创建不可变快照
  S->>B: 打开 runId Session 并写 goal
  S-->>C: runId，阶段=需求串讲
  C->>S: step(artifact=需求简报)
  S->>B: 镜像 requirements
  C->>S: step(触发反串讲)
  S->>W: 执行反串讲
  W-->>S: reverse_brief
  S->>B: 镜像产物
  C->>S: 推进需求对齐、说明文档与文档评审
  S->>B: 镜像 alignment / design_doc
  C->>S: step(pass) 进入 Coding
  S->>B: hasPlan?
  alt 尚未建立计划
    B-->>S: false
    S-->>C: 拒绝转换，无状态变化
    C->>S: agent_plan_update
    S->>B: 原子写 plan.json / plan.md
  end
  C->>S: step(pass)
  S->>W: 阶段提示包含当前 artifacts 与 plan
  W-->>S: unified diff
  S->>B: 镜像 coding
  C->>S: 审查后进入自验证/联调
  C->>S: step(pass)
  S->>B: 写最终报告并删除迭代 Buffer
  S-->>C: status=complete + report
```

图 4：异步能力申请、主 Agent 中介与 Doorbell

```mermaid
sequenceDiagram
  autonumber
  participant C as 主 Agent
  participant S as server / jobs
  participant P as profiles / materials
  participant B as Work Buffer
  participant D as Doorbell
  participant A as Provider Adapter
  C->>S: agent_job_start(goal, project, assignments)
  S->>P: 逐项校验项目、能力目录并生成快照
  alt 任一 assignment 无效
    P-->>S: 错误
    S-->>C: 事务失败，零 Worker、零 Buffer
  else 全部有效
    S->>B: openSession + goal
    S-->>C: 立即返回 sessionId / jobIds
  S->>A: prompt + nonce + 默认空能力列表
  A-->>S: question 或 capability_request 或 result
  alt capability_request
    S->>B: 保存 request 审计条目
    S->>D: add capability_request
    D-->>S: 事件已入队
    S-->>C: 可选 notifications/message
    C->>S: agent_job_wait(focus, costByKind)
    S->>D: wait + 租约领取 + 通用评分
    D-->>C: events + priorityScore + recommendation
    C->>C: 在自己的工具环境评估并执行/拒绝能力
    C->>S: agent_job_reply(approve/deny + result + grant?)
    S->>D: resolve(eventId, resolutionDigest)
    S->>B: 记录决定与脱敏结果，grant 计数
    S->>P: 组装续轮，附可信决定、不可信结果和 contextPack
    S->>A: 新回合 prompt
    A-->>S: result
    S->>B: append worker_result
    S->>D: add job_result
  else question
    S->>B: 保存 question 审计条目
    S->>D: add question
    C->>S: agent_job_wait
    S-->>C: question
    C->>S: agent_job_reply(reply/takeover)
    S->>A: 新回合 prompt，附主 Agent 回答
    A-->>S: result
    S->>B: append worker_result
    S->>D: add job_result
  else result
    S->>B: append worker_result
    S->>D: add job_result
  end
  C->>S: agent_job_wait
  S-->>C: job_result + digest + preview
  C->>S: agent_job_reply(ack/feedback/takeover)
  C->>S: agent_plan_update + agent_work_finalize
  S->>B: 写 final report，成功后删 buffer
  end
```

## 10. 数据流

图 5：异步任务数据流

```mermaid
flowchart LR
  GOAL["goal + project + assignments"] --> VAL["profiles / materials：事务式全量校验"]
  VAL --> SNAP["每 assignment 的锁定 route + 不可变快照"]
  SNAP --> Q["jobs 调度队列：Session/全局并发槽"]
  Q --> PR["prompt：任务、材料、nonce、grant 描述"]
  PR --> AD["Provider Adapter"]
  AD --> PARSE["control-protocol：result / question / capability_request"]
  PARSE -->|"result"| RES["Buffer worker_result + job_result"]
  PARSE -->|"question"| DQ["Buffer question + Doorbell question"]
  PARSE -->|"capability_request"| CR["Buffer request + Doorbell capability_request"]
  DQ --> WAIT["agent_job_wait：租约 + 通用评分"]
  CR --> WAIT
  RES --> WAIT
  WAIT --> MAIN["主 Agent：立即/检查点/排队决策"]
  MAIN --> DEC["agent_job_reply：幂等解决"]
  DEC -->|"reply/approve/deny"| CONT["上轮输出 + 可信决定 + 不可信结果 + contextPack"]
  CONT --> PR
  DEC -->|"feedback/retry"| Q
  DEC -->|"takeover"| TAKE["blocked + main_takeover"]
  RES --> FIN["agent_work_finalize"]
  DQ --> FIN
  CR --> FIN
  FIN --> REPORT["reports/*.md"]
  FIN --> CLEAN["删除 buffer/sessionId"]
  CLEAN -->|"失败"| PENDING["cleanup/sessionId.json + cleanupPending"]
```

图 6：Work Buffer 生命周期与资源回收

```mermaid
flowchart TD
  OPEN["openSession + goal"] --> ACTIVE["active session"]
  OPEN -->|"已有 8 个活跃 session"| FULL["拒绝新 session"]
  ACTIVE --> APPEND["append：quota/visibility/digest"]
  ACTIVE --> PLAN["setPlan：revision + icons"]
  ACTIVE --> PACK["contextPack：plan + pinned + shared + own assignment"]
  PACK --> PROMPT["续轮上下文，受 128 KiB 与总 prompt 预算限制"]
  APPEND --> ACTIVE
  PLAN --> ACTIVE
  ACTIVE -->|"completed/cancelled/failed/interrupted/expired"| REPORT["原子写精炼报告"]
  REPORT -->|"写失败"| KEEP["保留完整 Buffer"]
  REPORT -->|"写成功"| DELETE["删除 buffer/sessionId"]
  DELETE --> DONE["仅保留限额内 reports"]
  DELETE -->|"删除失败"| PENDING["cleanup marker，下次重试"]
  ACTIVE -->|"滑动 TTL 到期"| REPORT
```

## 11. 核心数据结构

| 结构 | 关键字段 | 说明 |
| --- | --- | --- |
| `Config` | `defaultProfile`、`profiles`、`capabilities?` | 严格拒绝未知字段与明文密钥。`capabilities` 经 catalog 校验后冻结。 |
| `Profile` | `type/model/projects/defaultProject?` 及适配器字段 | 每个 profile 独立项目白名单。`authorizeProject` 解析并返回 canonical root。 |
| `TaskSnapshot` | `head/materials/bytes/count` | 启动后不可变。续轮只追加受控上下文，不重读材料。 |
| `JobSession` | `sessionId/title/goal/project/status/jobs/maxConcurrency/maxRounds/running/capabilityAudit/createdAt/updatedAt/expiresAt` | 1 个或 N 个 Job 的父容器。`status` 为 active、finalizing、completed、cancelled、failed 或 interrupted。 |
| `AsyncJob` | `jobId/assignmentId/sessionId/task/route/grants/attempt/rounds/status/reviewState/usage/elapsedMs/pendingEventId/pendingRequest/result/failure` | 每 assignment 一份。`status` 为 queued、running、waiting、completed、failed、blocked、cancelled 或 interrupted。 |
| `DoorbellEvent` | `eventId/sessionId/jobId/assignmentId/kind/blocking/deadlineAt/expiresAt/replyCostHint/payload/status/sequence/leaseId/leaseCount/leaseExpiresAt/resolutionAction/resolutionDigest` | `status` 为 pending、claimed、resolved、cancelled 或 expired。 |
| `CapabilityDescriptor` | `id/kind/label/description/maxCalls` | 只描述能力，不含可执行命令、路径、URL 或凭据。 |
| `GrantState` | descriptor、`usedCalls`、`remainingCalls` | 每个 assignment 独立维护，最多 32 项。 |
| `BufferManifest` | `schemaVersion/sessionId/title/projectDigest/identity/routes/status/createdAt/updatedAt/expiresAt/bytes/pinnedBytes/entryCount/nextSeq/planRevision` | 身份与项目只存摘要。终态增加 `reportStamp` 和 `reportDigest`。 |
| `BufferEntry` | `id/sequence/assignmentId/kind/actor/visibility/title/summary/content/digest/bytes/pinned/refs/createdAt` | 正文只在磁盘；公开列表不返回正文。 |
| `Plan` | `sessionId/revision/title/items/updatedAt`；item：`id/title/owner/acceptance/status/assignmentIds/evidenceRefs/note` | 主 Agent 独占写，带 expectedRevision。 |
| `FinalReport` | `sessionId/status/summary/reportFile/relativeReportPath/reportBytes/reportDigest/cleanupPending/entriesRemoved/planItems` | `reportFile` 为本地绝对路径，报告正文内只保留相对信息与脱敏占位符。 |
| `WorkflowRun` | `runId/workflowDef/status/stage/route/snapshot/attempts/current/artifacts/transitions/bufferSessionId/bufferReport/createdAt/updatedAt/expiresAt/busy` | `current` 为阶段到当前 artifact 的引用。Buffer 可用时 `bufferSessionId=runId`。 |
| `Artifact` | `id/stage/kind/name/content/digest/bytes/chars/attempt/createdAt/bufferEntryId?/bufferPath?/file?` | 内存受 256 KiB/项和 1 MiB/run 限制；响应只返回摘要。 |

## 12. 限额、取消、失败与恢复

- `agent_job_start` 的输入上限：goal/assignment.task 各 12,000 字符，assignment 1 至 8，Session 内并发 1 至 8，回合 1 至 12。任务材料仍受 160 文件与 768 KiB prompt 上限约束。
- `agent_job_reply.content` 在参数层最多 65,536 字符，feedback 最多 4,000。grant 的 `maxCalls` 最多 16。
- Worker 普通输出作为 result 时不得超过 Buffer 单条 256 KiB。读取或追加超过 Session 2 MiB/200 条会被拒绝。
- 所有模型调用的失败都进入明确状态。Review 同步调用保留三次尝试和 30 分钟；Workflow 保持每阶段三次、总转换 24 次；Async Job 以 `attempt` 和 `rounds` 分开计量。
- 控制协议错误、输出超限、Provider 失败或回合耗尽是 `failed` 路径，不自动切换订阅。主 Agent 可在次数允许时 `retry`，或 `takeover`。
- 取消运行中 Job 时先置 cancelled 再 abort，晚到的模型结果被丢弃。取消等待事件时事件置 cancelled，晚到 reply 被拒绝。
- 已解决事件在下一次 prune/容量清理时按默认 5 分钟阈值回收。相同决定重放是幂等读取，不同决定重放报冲突。租约过期仅允许重领，不改变事件内容。
- 工作流 Worker 显式取消会写 cancelled 报告并清理 Buffer。连接关闭保留接管记录。异步会话使用 `agent_work_finalize` 显式收尾。后台每分钟检查过期的会话，过期后中止在途 Worker 并关闭待处理事件。
- 报告清理采用先写后删。删除失败留 cleanup marker；报告写入失败不删除原 Buffer。
- 进程退出后只做显式本地接管，见 7.6。计费不明的请求不重放。
- Harness 的 `max-tokens` 和 Chat 的 `length` 归入 `OUTPUT_LIMIT`。区分输出截断、4 MiB 响应上限、超时、会话不符、退出异常和未知结束原因。明确触顶时拒绝原样重试，保留已知用量，丢弃不完整输出。

## 13. 安装、发布与隐私检查

- 发布入口为 `install.ps1`，下载同标签 ZIP 与 `SHA256SUMS.txt`，校验 SHA-256 后解压并调用 `setup.mjs install --mode auto`。
- 自动模式：Harness 与 API 都存在生成 multi，仅 Harness 生成 desktop，仅 API 生成 api，均不存在则零写入失败。已有配置不覆盖。
- `setup.mjs` 的托管文件包含 server、package、全部 `lib/*.mjs`、worker.yml 和 workflow；离线握手检查 16 个工具和默认订阅。安装、验证或注册失败时回滚本次创建内容。
- 安装验证和自动化测试必须使用隔离的 `CODEX_HOME`、`AGENT_DELEGATE_CONFIG` 与临时项目，不得修改正式配置。
- `scripts/check-privacy.mjs` 扫描 Git 可见的 Markdown，拒绝 Windows/Unix 用户路径、个人邮箱、手机号、服务令牌、凭据赋值和私钥块；只报告文件名、行号和规则，不回显命中原文。
- 本地 `工作纪要.local.md` 与 `.local/` 保持忽略，不进入仓库或 Release。

## 14. 兼容与测试不变量

- 保留 v1/v2 的 `agent_status`、`agent_delegate`、`agent_revise` 行为和 legacy tool alias。
- 保留 `development` 工作流的阶段名、回退表、三次阶段上限、24 次转换、24 小时过期和 8 个 run 容量。
- 新异步工具不依赖旧客户端支持 logging。长轮询和状态查询可用于任意标准 MCP stdio 客户端。
- Chat Completions 仍不发送 tools 字段；Harness 仍关闭文件、Shell、Web、Skill、插件和反向委派。
- 测试必须覆盖：启动事务失败零写入、1-to-N 并发与 route 锁定、Doorbell 租约过期和幂等冲突、默认零能力、批准/拒绝/接管、控制块失败关闭、Worker 上下文可见性隔离、Buffer 配额/原子写/Git 自忽略、报告先写后删、工作流计划门禁、隐私扫描和安装器 16 工具握手。
