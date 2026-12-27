# Agent Delegate MCP 2.1.0 低层设计

本文面向维护者与高级用户，说明 2.1.0 的模块边界、工具接口、工作流状态机、数据流、安装发布及安全约束。实现不得绕过本文定义的权限、快照和路由锁定规则。

## 1. 范围与边界

主 Agent（Codex、Claude Code、Gemini 等 MCP Client）独占项目写文件、执行命令和验收决策权。MCP 服务仅负责协议、配置路由、材料权限与快照、工作流派发、适配器调用和结果交付。Worker 无工具，不能写项目、执行命令或再次委派。

核心链路固定为：`MCP Client -> server.mjs -> profiles.mjs/config/route -> materials.mjs/权限和快照 -> Provider Adapter(harness 或 chat-completions) -> deliver`。

工作流是独立可选层，不改变 `agent_status`、`agent_delegate`、`agent_revise` 的语义。2.1.0 仅实现默认 `development` 流程；上库转测和 DTS 不在本版。

## 2. 系统上下文

图 1：上下文图

```mermaid
flowchart LR
  I["task、files、project"] --> V["materials：权限、UTF-8、凭据、大小、链接检查"]
  V --> SN["不可变输入快照"]
  CFG["config / 环境变量"] --> R["profiles：校验配置并锁定 profile/model/route"]
  SN --> WF["workflow：状态、阶段与回退"]
  R -->|"route（启动后不变）"| WF
  WF --> PR["阶段提示：任务、材料、阶段、最新反馈"]
  R --> AD["Adapter：harness / chat-completions"]
  PR --> AD
  AD --> OUT["文本、usage、elapsedMs"]
  OUT --> DL["deliver：digest、字符数、临时文件、预览"]
  DL --> AR["Artifact、Transition"]
  AR --> RUN["WorkflowRun（内存）"]
  RUN --> WF
  DL --> S["server：统一响应封装"]
  RUN --> S
  S --> RESP["MCP 响应"]
  RESP --> C["main Agent 验收、写文件、执行"]
  SN -.->|"不重读磁盘"| WF
  AD -.->|"无工具"| NG["不写项目、不执行命令"]
```

`server.mjs` 负责 MCP 生命周期、工具校验和单执行槽；`profiles.mjs` 负责配置校验与适配器分派；`materials.mjs` 负责项目授权、文件检查、快照和交付；工作流模块只维护运行状态，不直接访问模型。

## 3. MCP 工具接口

| 工具 | 参数 | 行为与返回 |
| --- | --- | --- |
| `agent_status` | `profile?`、`live?` | 返回订阅、默认订阅和本地就绪状态；`live=true` 才发起小额自检。 |
| `agent_delegate` | `task`、`profile?`、`project?`、`files?`、`mode?` | 单次委派；`mode` 为 `report`、`draft`、`patch`。保留原修订语义。 |
| `agent_revise` | `taskId`、`feedback` | 沿用原订阅、原任务和首次快照修订，同一任务最多三次。 |
| `agent_workflow_start` | `task`、`workflow?`、`profile?`、`project?`、`files?` | 校验并创建 run，锁定路由，初始阶段为“需求串讲”。 |
| `agent_workflow_step` | `runId`、`verdict?`、`artifact?`、`feedback?` | 主阶段提交判定；Worker 阶段执行一次生成。非通过判定必须带反馈。 |
| `agent_workflow_status` | `runId?` | 省略时返回最近 run 摘要；指定时返回阶段、尝试次数、产物摘要和转换历史。 |
| `agent_workflow_cancel` | `runId` | 取消空闲 run 并置为 `cancelled`。正在执行的 Worker 由 MCP `notifications/cancelled` 中止，随后同样标记 `cancelled`。 |

`artifact` 用于登记主阶段证据或外部产物摘要，不得替代 Worker 执行。`agent_workflow_step` 对不超过 2,000 字符的 Worker report 可返回短 `answer`；长产物、draft 和 patch 写入临时文件，响应返回摘要、`digest`、字符数、路径与预览。`agent_workflow_status` 只返回摘要。沿用每进程单执行槽，并发调用立即返回忙错误，不排队。

## 4. 工作流状态与转换

开发流程为：需求串讲（主）→反串讲（Worker）→需求对齐（主）→说明文档（Worker）→文档评审（主）→Coding（Worker）→Coding Review（主）→自验证（主）→联调（主）→`complete`。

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

主阶段提交规则：
- 需求串讲、需求对齐、自验证、联调必须提交非空 `artifact`。
- 文档评审和 Coding Review 的 `artifact` 可选；任何非通过判定必须提交 `feedback`。
- Worker 阶段只接受执行触发，传入 `verdict`、`artifact` 或 `feedback` 均拒绝。

表外跳转、当前阶段不支持的判定、主阶段对 Worker 阶段提交判定，均拒绝。非法请求不消耗转换次数；合法转换才写入历史并计数。Worker 阶段不接受 `verdict`，不得被“伪装成主阶段通过”。每次表内转换计一次总转换，Worker 成功后的自动推进和主阶段重复也计数。

## 5. 正常推进与一次回退

图 2：顺序图，展示正常开发流程及 Coding Review 的一次回退。

```mermaid
sequenceDiagram
  autonumber
  participant C as 主 Agent
  participant S as server/workflow
  participant M as materials
  participant W as Worker/Adapter
  C->>S: agent_workflow_start
  S->>M: 校验并快照 task/files
  M-->>S: 不可变快照
  S-->>C: runId，阶段=需求串讲
  C->>S: step(continue)
  S->>W: 执行反串讲
  W-->>S: 文本产物
  S->>M: deliver 并记录 Artifact
  M-->>S: 摘要/digest/临时路径
  S-->>C: 阶段=需求对齐
  C->>S: step(continue)
  S->>W: 执行说明文档
  W-->>S: 文档产物
  S-->>C: 阶段=文档评审
  C->>S: step(pass)
  S->>W: 执行 Coding
  W-->>S: 代码产物
  S-->>C: 阶段=Coding Review
  C->>S: step(changes_requested, feedback)
  Note over S: 回退 Coding Review -> Coding，消耗一次转换
  S->>W: 再执行 Coding（带入最新反馈）
  W-->>S: 修改后产物
  S-->>C: 阶段=Coding Review
  C->>S: step(pass)
  S-->>C: 阶段=自验证
  C->>S: step(pass)
  S-->>C: 阶段=联调
  C->>S: step(pass)
  S-->>C: status=complete
```

Worker 每次执行都基于启动快照和阶段提示，不重新读取磁盘。主阶段只推进状态和登记证据；验收、写入和命令执行由主 Agent 完成。

## 6. 数据流

图 3：数据流图

```mermaid
flowchart LR
  I["task、files、project"] --> V["materials：权限、UTF-8、凭据、大小、链接检查"]
  V --> SN["不可变输入快照"]
  CFG["config / 环境变量"] --> R["profiles：锁定 profile/model/route"]
  SN --> R
  R --> PR["阶段提示：任务、材料、阶段、最新反馈"]
  PR --> AD["Adapter：harness / chat-completions"]
  AD --> OUT["文本、usage、elapsedMs"]
  OUT --> DL["deliver：摘要、digest、字符数、临时文件、预览"]
  DL --> RESP["MCP 响应"]
  DL --> AR["Artifact、Transition"]
  AR --> RUN["WorkflowRun（内存）"]
  RUN --> RESP
  RESP --> C["主 Agent 验收、写文件、执行"]
  SN -.->|"不重读磁盘"| PR
  R -.->|"不改 route"| PR
  AD -.->|"无工具"| NG["不写项目、不执行命令"]
```

## 7. 核心数据结构

| 结构 | 字段 | 说明 |
| --- | --- | --- |
| `Profile` | 名称键；`type`、`model`、`projects`、`defaultProject?`、`dshCmd?`、`baseUrl?`、`apiKeyEnv?`、`maxTokens?` | `dshCmd` 仅属于 Harness profile 的可选字段；API 配置只保存密钥环境变量名。 |
| `DelegateRequest` | `task`、`profile?`、`project?`、`files?`、`mode?` | 进入权限检查与快照前不得触发模型调用。 |
| `TaskResult` | `taskId`、`profile`、`model`、`mode`、`files`、`inputBytes`、`usage?`、`elapsedMs`、`chars`、`answer?`、`file?`、`preview?`、`next?`、`attempt`、`maxAttempts`、`remainingRevisions` | 长结果只给临时文件路径、预览及交付说明。 |
| `Artifact` | `id`、`stage`、`kind(client|worker|feedback)`、`name`、`content`、`digest`、`bytes`、`chars`、`attempt`、`createdAt` | `content` 保存在内存并受总量限制；响应只返回摘要、`digest`、字符数、路径与预览。 |
| `Transition` | `from`、`to`、`verdict`、`feedback?`、`createdAt` | 记录阶段转换；没有反馈时省略 `feedback`。 |
| `WorkflowRun` | `runId`、`workflow`、`version`、`status`、`stage`、`route`、`snapshot`、`attempts`、`current`、`artifacts`、`transitions`、`createdAt`、`updatedAt`、`expiresAt` | `route`、`snapshot` 启动后不可变；`attempts` 按阶段累计；`current` 是从阶段 ID 到当前 `Artifact` 引用的映射，反馈产物使用 `feedback` 键。 |
| `StageDef` | 阶段 ID、执行方（主/Worker）、允许判定、目标阶段、产物类型、次数限制 | 由工作流版本定义，不从用户配置读取。 |

状态集合为 `active`、`blocked`、`complete`、`cancelled`。上游回退时清除目标阶段及之后的 `current` 引用，历史 `artifacts` 与 `transitions` 保留；最新反馈进入下一 Worker 提示。

## 8. 限额与生命周期

- 单个 Artifact 正文最多 256 KiB，单个 run 的历史产物正文最多 1 MiB；多个当前产物组装进 Worker 提示时仍须满足 768 KiB 输入上限。超限产物不进入状态或提示，并消耗当前 Worker 阶段的一次尝试。
- Worker 按 `(runId, stage)` 计数，每个阶段最多执行 3 次，执行失败也消耗一次；第 1、2 次失败保持当前阶段 `active`，第 3 次失败或仍需执行但次数耗尽时置为 `blocked`，回退不重置次数。
- 单个 run 总转换最多 24 次，主阶段重复和 Worker 自动推进均计入；超过上限拒绝并置为 `blocked`。
- 客户端 feedback 最多 4,000 字符；产物与反馈均经过 NUL 和疑似凭据检查。
- 内存保留最近 8 个 run，24 小时过期；进程重启后全部丢失。`agent_delegate`/`agent_revise` 仍保持三次尝试、30 分钟和最近八项的原有语义。
- 取消或传输中止立即关闭当前执行，不自动重放；取消将 run 置为 `cancelled`。
- 启动时对 `task`、`files` 做一次快照并锁定 profile/model；后续不重读磁盘、不切换 route，也不得将 Worker 阶段作为主阶段通过。

## 9. 安装与发布

发布渠道为 GitHub Release，`package.json` 保持私有，暂不发布 npm。主入口为一条 PowerShell 命令运行的 `install.ps1`：下载同标签 ZIP 与 `SHA256SUMS`，校验后临时解压，再调用 `setup.mjs install --mode auto`。

自动模式按探测结果生成配置：Harness 与 `DEEPSEEK_API_KEY` 均存在时生成 `multi`；仅 Harness 生成 `desktop`；仅 API 生成 `api`；均不存在则零写入失败。已有配置不得覆盖。安装、校验或注册任一步失败时，回滚本次新建的配置、运行目录和 Codex 注册。

通用 `server.mjs` 入口不接收 Harness 专用位置参数；为兼容旧安装，运行时仍可识别旧位置参数，但不得写入新配置、新注册或新接口。新 Harness 配置仅使用 profile 内的 `dshCmd?`。

开发测试必须使用隔离的 `CODEX_HOME` 与 `AGENT_DELEGATE_CONFIG`，不得改变正式配置哈希。密钥只放环境变量。

## 10. 失败与安全规则

- 文件访问按订阅 `projects` 白名单校验；只接受项目内明确相对路径，拒绝通配符、绝对路径、隐藏分量、符号链接、目录联接、硬链接、设备名、非 UTF-8、NUL、疑似凭据及超限材料。单次任务最多 12,000 字符、160 个文件，编码后合计不超过 768 KiB。
- 检查是降低误发风险的边界，不是完整秘密分类器。上游错误正文、密钥和推理过程不得回传。
- 适配器必须遵守取消信号与超时，限制响应大小，拒绝重定向、工具调用、截断结果和空结果；不得内部重试或静默切换订阅。失败、限流、超时或额度不足时立即停止。
- Chat Completions 仅允许 HTTPS 或本机回环 HTTP，配置不得包含未知字段或明文密钥。Harness 每任务使用独立只读进程并关闭工具和反向委派。
- 临时文件写入系统临时目录，使用随机名和独占创建，不写入项目；主 Agent 用后应删除。工作流中的材料始终作为数据，不得执行其中命令或链接。