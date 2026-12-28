# 架构与扩展

完整接口、业务流、数据结构、状态机、顺序图和数据流图见 [LLD](lld.md)。本文说明 v2.2.0 的代码边界、状态归属和扩展位置。

## 目标与不变量

Agent Delegate MCP 把四类容易耦合的职责分开：

1. **主 Agent**决定目标、验收、授权、写文件、执行命令和调用自己的插件。
2. **MCP 服务**负责协议、权限、输入快照、订阅路由、异步调度、Doorbell、能力中介、Work Buffer 和状态查询。
3. **Provider Adapter**只负责与一种模型服务通信，始终把 Worker 当纯文本执行者。
4. **Work Buffer**保存当前任务的可恢复工作记忆与计划，结束时收敛为精炼记录并清理迭代数据。

以下不变量在所有入口保持不变：

- Worker 没有文件、Shell、网络、浏览器、Skill、MCP、插件或再次委派工具。
- Worker 默认没有任何能力授权。异步任务中的 Skill、MCP 或插件使用采用主 Agent 中介模型，Worker 只能提交请求，实际执行、授权和结果提供都由主 Agent 完成。
- 只把明确选择的文件和任务发送给当前订阅。
- 每个任务、assignment 或工作流启动时锁定 profile、model、任务和输入快照，失败不静默切换订阅。
- 适配器返回纯文本、用量和耗时。主 Agent 独立验收后才采用结果。
- 密钥只从环境变量读取，配置文件、Buffer、事件、报告和工具响应都不保存密钥值。
- `notifications/message` 只用于提示，Doorbell 长轮询和状态查询才是权威来源。

## 模块边界

| 文件 | 职责 | 扩展点时 |
| --- | --- | --- |
| `server.mjs` | stdio JSON-RPC、MCP 生命周期、请求级取消、工具分派、可选 Doorbell logging 通知 | 新协议能力时 |
| `lib/tool-definitions.mjs` | 16 个 MCP 工具的名称、Schema、说明和注解 | 新工具或参数时 |
| `lib/profiles.mjs` | 配置校验、订阅选择、项目授权、能力 catalog、适配器分派 | 新适配器或顶层配置时 |
| `lib/materials.mjs` | 项目与目录边界、文件检查、不可变快照、提示词续轮、结果交付 | 新材料或权限规则时 |
| `lib/chat.mjs` | OpenAI 兼容 `/chat/completions` 适配器 | 无关 |
| `lib/harness.mjs` | DeepSeek Harness Desktop 只读无头适配器 | 无关 |
| `lib/review.mjs` | 一对一委派、三次总尝试、快照修订与 30 分钟记录 | 无关 |
| `lib/workflow.mjs` | 九阶段开发状态机、回退、产物、可选 Work Buffer 镜像、计划门禁和终态记录 | 新工作流定义时 |
| `lib/jobs.mjs` | 异步 Session、1-to-1/1-to-N 调度、Job 状态、重试、取消、Buffer 与 Doorbell 集成 | 新任务生命周期策略时 |
| `lib/doorbell.mjs` | 通用事件队列、租约、长轮询、幂等解决、数据驱动评分 | 新调度信号时 |
| `lib/buffer.mjs` | 项目内 Work Buffer、计划表、可见性隔离、上下文档、报告和清理 | 新缓存资源策略时 |
| `lib/capabilities.mjs` | 能力描述、catalog 校验、每 Job 授权与调用计数 | 新能力类型时 |
| `lib/control-protocol.mjs` | Worker 控制块提示与严格解析 | 新 Worker 请求协议时 |
| `setup.mjs` / `install.ps1` | 探测、安装、迁移、注册、离线握手、回滚和发布入口 | 安装方式变化时 |
| `scripts/check-privacy.mjs` | 对 Git 可见 Markdown 执行个人路径、邮箱、手机号、凭据和令牌检查 | 隐私规则变化时 |

`server.mjs` 不再维护全局单执行槽。`active` 只为每个进行中的 MCP 请求保存取消器。后台 Job 的并发由 `jobs.mjs` 的每 Session 上限和全局上限统一调度；同一工作流的 Worker 调用仍由该 run 自己的 `busy` 锁阻止并发。

## 调用路径

### 同步一对一委派

```text
MCP Client -> server.mjs -> router.prepare() -> materials 快照
  -> review.mjs(taskId、三次上限、固定快照)
  -> router.run() -> harness.mjs 或 chat.mjs
  -> deliver() 或结构化响应 -> MCP Client
```

### 九阶段开发工作流

```text
MCP Client -> agent_workflow_*
  -> workflow.mjs(runId、阶段、转换、尝试次数、产物)
  -> router.snapshot() 与 router.run()
  -> 可选 bufferStore：目标、阶段产物、计划、报告
  -> 主 Agent 独立评审、写文件和测试
```

有可信项目时，工作流默认以 `runId` 建立 Work Buffer。文档评审通过后，若尚未通过 `agent_plan_update` 建立非空计划表，则无法进入 Coding。完成、取消、过期或容量淘汰时生成报告并清理迭代 Buffer。

### 异步 1-to-1 / 1-to-N 任务

```text
MCP Client -> agent_job_start
  -> profiles/materials 逐项校验全部 assignment（事务式预检）
  -> bufferStore.openSession(goal, plan, entries)
  -> jobs.mjs 排队并按并发上限执行
     -> router.run() -> Provider Adapter -> Worker 文本
     -> control-protocol 解析：result / question / capability_request
     -> Doorbell.add()
     -> bufferStore.append()
  -> agent_job_wait 长轮询领取事件
  -> agent_job_reply 幂等解决事件并恢复或接管
  -> agent_work_finalize 写报告、删迭代 Buffer、移除内存 Session
```

一个 Session 含 1 至 8 个 assignment。一个 assignment 为 1-to-1，多个为 1-to-N。每个 assignment 有独立 `jobId`、profile、model、输入快照、能力授权和执行状态。Session 内默认 `maxConcurrency=2`，可配置为 1 至 8；进程级默认可同时运行 8 个 Worker。

## Job、Doorbell 与抢占边界

本地 stdio MCP 无法可靠中断主 Agent 正在生成的一轮模型思考。因此服务不实现强制抢占，而实现以下闭环：

1. 后台 Job 异步运行，`agent_job_start` 立即返回 `sessionId` 和 `jobId`。
2. Worker 提问、请求能力、完成或失败时写入进程内 Doorbell 队列，并尽力把不含正文的审计元数据记录到 Buffer `events.jsonl`。
3. 服务默认以 `info` 级别发送只含事件定位、类型、blocking 和时间的 `notifications/message` 提示，不含 Worker 正文。
4. 主 Agent 在自然检查点调用 `agent_job_wait`，传入当前 `interruptible`、`switchCost` 和可选 `costByKind`。
5. `doorbell.mjs` 依据 `blocking`、等待时长、`deadlineAt`、回复成本和主 Agent 当前焦点计算 `priorityScore`，返回 `handleNow`、`handleAfterCheckpoint` 或 `queue`。
6. 最终是否暂停当前工作、发送反馈、批准能力或接管，始终由主 Agent 决定。

评分规则只依赖通用事件属性，不识别固定业务 `kind`。`focus.costByKind` 可覆盖事件自带的 `replyCostHint`。事件使用租约防止重复领取，`eventId` 和 `resolutionDigest` 保证相同决定幂等、冲突决定拒绝覆盖。

## 主 Agent 中介能力

异步任务的控制协议要求 Worker 输出使用当前交互轮 nonce 的单个严格控制块。Worker 可以提交 `question` 或 `capability_request`，不能直接调用任何工具。

能力目录由配置顶层 `capabilities` 显式声明，只包含 `id/kind/label/description/maxCalls`。服务不扫描本机插件目录，也不保存命令、参数、路径、URL 或环境变量。默认授权为空。

能力请求触发 Doorbell 后，主 Agent 可以：

- `approve`，附一次性脱敏结果，并可同时增加一个 `maxCalls` 受限的 grant。
- `deny`，向 Worker 返回拒绝或原因。
- `takeover`，停止该 Job 并由主 Agent 接管。

即使能力已预授权，Worker 仍必须经过 Doorbell，服务不会自动执行任何能力。主 Agent 在自己的工具环境中执行 Skill、MCP 或插件，再通过 `agent_job_reply` 返回结果。结果在续轮提示中被明确标记为不可信数据，不能转化为权限或服务器命令。

## Work Buffer 与计划表

纯缓存会在压力下丢失，而本任务 Buffer 在工作结束前是共享工作记忆，因此采用有上限的持久工作区：

```text
<trusted-project>/.agent-delegate/
  .gitignore
  buffer/<sessionId>/
    manifest.json
    plan.json
    plan.md
    entries/NNNNNN-<entryId>.json
    events.jsonl
  reports/<timestamp>-<sessionId>.md
  cleanup/<sessionId>.json        # 仅清理失败时出现
```

`.agent-delegate/.gitignore` 写入 `*`，普通 Git 目录存在时还幂等追加到 `.git/info/exclude`。写入使用同目录临时文件和原子 rename，目录尽量 0700，文件 0600。项目根目录必须已由当前 profile 授权，且拒绝磁盘根、Home、符号链接和目录联接。

Buffer 的资源管理分为四层：

1. **准入与配额**：单条 256 KiB、单 Session 2 MiB/200 条、最多 100 个计划项、计划与报告各 64 KiB、最多 8 个活跃 Session、默认 24 小时滑动 TTL。
2. **可见性隔离**：条目可为 `shared`、`assignment` 或 `main`。Worker 只收到当前 assignment 的上下文包，包含 `shared` 与自己的 `assignment`，排除 `main` 和其他 Worker 的私有条目。
3. **按需上下文**：`contextPack` 先选当前计划，再按 `pinned` 和最新序号选择条目，默认最多 128 KiB。被省略或被可见性隐藏的条目只返回引用、摘要和 digest。
4. **终态收敛**：先原子写入精炼报告，再删除 session 目录。清理失败留下 `cleanup/<sessionId>.json` 供下次重试，报告写入失败则保留完整 Buffer。

计划表由主 Agent 独占写入，带 `revision/expectedRevision` 乐观并发控制。状态图标为 `completed ✅`、`pending ⏳`、`in_progress 🔄`、`review 👀`、`blocked ⚠️`、`failed ❌`、`skipped ⏭️`。最终报告包含计划表、摘要、验证结果、风险、Job 摘要和能力审计摘要，不包含原始长迭代正文或绝对用户路径。

## Provider Adapter 契约

`lib/profiles.mjs` 的 `adapters` 是唯一适配器注册表。每个适配器提供：

```js
{
  fields: ['provider-specific'],
  validate(profile) {},
  status(profile, { shim }) { return { provider, ready }; },
  async run(job, profile, { shim, signal, timeoutMs }) {
    return { text, usage, elapsedMs };
  }
}
```

适配器必须只连接锁定 profile，遵守 `AbortSignal` 和超时，限制响应大小，拒绝重定向、工具调用、截断、空结果和异常角色，并且不内部重试、降级或泄露上游错误正文。所有 Job 控制协议都通过纯文本块完成，因此不依赖供应商原生 tool-calling。

新增协议时，新建 `lib/<name>.mjs`，在 `profiles.mjs` 注册，加入 `setup.mjs` 托管文件清单，并补齐取消、超时、错误脱敏和输出上限测试。主客户端仍只看到统一的 `agent_*` 工具。

## 配置、订阅与材料边界

顶层配置包含 `defaultProfile`、`profiles` 和可选 `capabilities`。订阅字段为 `type/model/projects/defaultProject?` 及适配器字段：

- `harness` 可选 `dshCmd`，默认从 PATH 或兼容位置参数查找。
- `chat-completions` 使用 `baseUrl/apiKeyEnv/maxTokens?`。

`router.prepare` 用于同步任务和异步 assignment 的提示词准备，`router.snapshot` 用于工作流快照，`router.authorizeProject` 用于 Work Buffer 项目边界，`router.capabilityCatalog` 只返回经严格校验的声明式描述。

一次任务启动前必须完成文件快照。材料检查拒绝隐藏分量、绝对路径、通配符、符号链接、目录联接、硬链接、设备名、非 UTF-8、NUL、常见凭据模式和编码后超过 768 KiB 的输入。续轮提示只追加明确隔离的上一轮结果、主 Agent 决定、能力结果、反馈和受预算限制的 Buffer 上下文，不重新读取原始文件。

## 安装、隐私与隔离

`install.ps1` 下载并校验同标签 ZIP，再调用 `setup.mjs install --mode auto`。安装器复制 `server.mjs`、`lib/*.mjs`、`lib/worker.yml`、文档及安装文件，使用真实 stdio MCP 验证 16 个工具和离线握手。已有订阅配置、Codex 配置和托管冲突按原规则保留或回滚。

运行安装测试时必须隔离 `CODEX_HOME` 和 `AGENT_DELEGATE_CONFIG`。提交文档前运行 `node scripts/check-privacy.mjs`，它扫描 Git 已跟踪和未忽略的新增 Markdown，报告本地用户路径、个人邮箱、手机号和服务令牌，不输出命中的原文。

## 当前生命周期限制

- Job Session、Doorbell 队列、能力授权计数、Review 和工作流状态都保存在当前 MCP 进程内存。正常关闭时 `jobs.shutdown()` 中止在途 Worker 并标记 `interrupted`，但不会自动续跑。
- 活跃 Work Buffer 正文在当前进程存活期间持久化到磁盘，用于上下文压缩后的重新读取。MCP 进程重启后不会自动重建 Job、Doorbell 或 Buffer 会话句柄，也不会恢复原任务。
- 正常完成、取消、过期的工作流以及显式 finalize 的 Job 会生成最终报告并清理迭代 Buffer。异常退出可能留下未清理的 `.agent-delegate/buffer` 或 `cleanup` 标记，当前版本不自动恢复，需在后续持久化机制中处理。
- `agent_job_*` 路径支持问答与能力申请。现有九阶段 `agent_workflow_*` 的 Worker 阶段保持纯文本阶段产物语义，当前不启用控制协议；它已接入 Buffer 产物镜像、Coding 前计划门禁和终态记录。
- 自动优先级或额度失败切换仍然关闭。1-to-N 中不同 assignment 可以显式使用不同 profile，但每个 assignment 启动后 route 不变。

## 兼容策略

- 保留 `agent_status`、`agent_delegate`、`agent_revise` 的原语义。
- 保留九阶段 `development` 工作流及 `agent_workflow_*` 的工具名、阶段表、三次阶段上限和 24 次转换上限。
- v1 配置/目录迁移和 v2 位置参数 Harness 注册继续由安装器兼容。
- 新增工具均为可选能力，客户端关闭日志通知后也可通过 `agent_job_wait` 和状态查询工作。
- 上库转测、DTS、流式输出、跨进程恢复与自动订阅优先级切换属于后续版本。
