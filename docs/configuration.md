# 安装与订阅配置

## 统一安装

安装器要求 Node.js 22 或更高版本。发布包中的 Windows 入口是 [install.ps1](../install.ps1)，支持 PowerShell 5.1 及以上版本。

在希望授权给 Worker 读取的项目目录运行：

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

脚本执行固定流程：

1. 下载当前 Release 的源码 ZIP 和 `SHA256SUMS.txt`。
2. 比较 ZIP 的 SHA-256，摘要不一致立即停止。
3. 解压到系统临时目录，调用解压包内的 `setup.mjs install --mode auto`。
4. 验证 stdio MCP 握手、16 个工具和默认订阅就绪状态，不发起计费模型调用。
5. 安装成功后清理临时目录；失败时回滚本次创建且尚未被修改的文件。

可用环境变量：

| 环境变量 | 用途 |
| --- | --- |
| `AGENT_DELEGATE_MODE` | `auto`、`api`、`desktop` 或 `multi`。 |
| `AGENT_DELEGATE_PROJECT` | 传给安装器的受信任项目绝对路径；省略时使用普通当前目录。 |
| `AGENT_DELEGATE_VERSION` | 指定 GitHub Release 标签；默认使用发行包内置版本。 |
| `AGENT_DELEGATE_AUTO_RULES` | 设为 `true` 时显式写入自动委派偏好规则。 |
| `AGENT_DELEGATE_ARCHIVE` / `AGENT_DELEGATE_CHECKSUM_FILE` | 仅供隔离测试使用本地 ZIP 与校验文件。 |

直接运行源码或已解压包时，入口为：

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
| `--project <dir>` | 加入允许读取的项目，可重复。 |
| `--default-project <dir>` | 指定带文件调用或 Work Buffer 的默认项目，必须在 `projects` 中。 |
| `--api-key-env <NAME>` | 自动生成 API 订阅时使用的环境变量名。 |
| `--auto-delegate` | 显式写入或更新带管理标记的自动委派规则。 |

有多个项目而只传一个 `--project` 时，该目录自动成为 `defaultProject`。已有配置文件不会被覆盖。

高级用户仍可使用 `node setup.mjs init api` 和 `node setup.mjs init multi` 只生成配置文件，再运行 `node setup.mjs install`。`init` 不执行安装，也不发起模型请求。

## 隔离测试与正式写入

开发或测试安装器时，必须同时把两个目标指向临时目录：

```powershell
$env:CODEX_HOME = "D:\Temp\agent-delegate-test\codex"
$env:AGENT_DELEGATE_CONFIG = "D:\Temp\agent-delegate-test\config.json"
```

此时 `setup.mjs` 只读写临时 `config.toml`、临时运行目录和临时订阅配置。正式安装时不要设置这两个覆盖变量，脚本才会写入用户自己的 Codex 配置。

`setup.mjs install` 默认不修改全局协作规则，只注册 MCP。旧 `codex-to-dsh` 规则会自动迁移。已有 `agent-delegate` 规则默认沿用，显式使用 `--auto-delegate` 可新增或更新托管段。运行目录按 `.managed` 标记识别文件归属，标记 2 对应基础模块，3 增加工作流，4 增加异步模块。遇到同名非托管文件会停止升级。卸载使用 `node setup.mjs uninstall` 或 `Uninstall.cmd`，保留订阅配置文件。

## 配置文件

默认配置路径：

- Windows：`%USERPROFILE%\.agent-delegate\config.json`
- Linux / macOS：`~/.agent-delegate/config.json`

设置 `AGENT_DELEGATE_CONFIG` 可改用其他本地绝对路径。文件使用 UTF-8，可含 BOM。配置文件只保存环境变量名，不保存密钥；未知字段会被拒绝。

顶层字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `defaultProfile` | 是 | `profiles` 中的键；省略工具参数 `profile` 时使用。 |
| `profiles` | 是 | 至少一个命名订阅。 |
| `capabilities` | 否 | 最多 32 个只读能力描述符，供主 Agent 浏览与显式授权。默认空数组。 |

每个订阅公共字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | `harness`、`chat-completions` 或已注册适配器。 |
| `model` | 是 | 供应商模型 ID，最多 160 字符。 |
| `projects` | 否 | 本地绝对路径数组，默认为空。读取文件、执行异步任务或使用 Work Buffer 时，目标项目必须在此白名单内。 |
| `defaultProject` | 否 | 必须在 `projects` 中；省略 `project` 且需要文件或 Work Buffer 时使用。 |

`harness` 独有字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `dshCmd` | 否 | 本地 `dsh.cmd` 绝对路径。自动安装会写入探测结果；省略时从 `PATH` 查找。 |

`chat-completions` 独有字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `baseUrl` | 是 | HTTPS 基址，或仅 `127.0.0.1` / `[::1]` 的 HTTP 基址。不能带账号、查询、片段或末尾 `/chat/completions`。 |
| `apiKeyEnv` | 是 | 大写环境变量名；服务端自动添加 Bearer 头。 |
| `maxTokens` | 否 | 1 至 32768；默认 `report` 为 8192，`draft` / `patch` 为 32768。 |

订阅名支持 Unicode 字母或数字开头，后续可有空格、点、下划线和连字符，最多 64 个字符。

## 能力目录

`capabilities` 是主 Agent 可见的声明式目录。服务不会扫描 Codex、Claude Code、Gemini 或系统目录，也不会从这里执行命令。主 Agent 先根据自己的现有插件、Skill、MCP 或用户规则确认可用项，再把对应描述符声明到配置中。

描述符字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 以字母开头的稳定 ASCII 标识，最多 64 字符。 |
| `kind` | 是 | 只允许 `skill`、`mcp` 或 `plugin`。 |
| `label` | 是 | 1 至 120 字符的显示名称。 |
| `description` | 是 | 1 至 500 字符的能力说明。 |
| `maxCalls` | 否 | 1 至 16，默认 1。限制当前 assignment 中主 Agent 可返回该能力结果的次数。仅新增授权不计次。 |

目录拒绝 `command`、`args`、URL、绝对路径、环境变量名、密钥值或其他未知字段。即使能力已在目录中，Worker 默认仍然没有任何授权。主 Agent 必须通过 `agent_job_start.assignments[].capabilityIds` 预授权，或在 Doorbell 事件中动态批准。任何已授权能力仍须逐次通过 Doorbell 由主 Agent 决定和代为执行。

## 多订阅与能力目录示例

```json
{
  "defaultProfile": "deepseek-api",
  "capabilities": [
    {
      "id": "design.node.inspect",
      "kind": "mcp",
      "label": "Design node inspection",
      "description": "Read selected node bounds and styles through a main-agent tool",
      "maxCalls": 2
    }
  ],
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

示例中的 `design.node.inspect` 只说明目录结构，不代表项目已安装该工具。DeepSeek 模型别名依据 2026-12-27 公开文档。Kimi 条目依据其公开基址与模型名编写，本项目没有使用真实 Kimi 密钥做线上验证，使用前应核对其当前参数、模型与额度。

## 项目授权

- 每个订阅独立配置 `projects`，切换订阅不会继承另一订阅目录权限。
- 路径使用本地绝对路径，不接受 UNC 路径、磁盘根目录或用户主目录。
- 异步会话要求顶层 `project` 已被涉及的每个订阅授权，并为该会话创建项目内 Work Buffer。
- 文件必须显式列出，不自动遍历目录。
- 同一文件通过不同路径别名传入时，以规范化后的真实路径比较。
- `.agent-delegate`、隐藏路径、符号链接、目录联接、硬链接、设备名和常见凭据格式会在材料读取阶段拒绝。

## 异步会话与 1-to-N

`agent_job_start` 创建一个 session，其中包含 1 至 8 个 assignment。一个 assignment 是 1-to-1，两个以上是 1-to-N。每个 assignment 使用自己的订阅、模型、文件快照、输出模式与能力授权；所有 assignment 在同一 `project` 下共享 Work Buffer。

```json
{
  "goal": "审查两个模块并返回简短报告",
  "project": "D:/Project/Example",
  "maxConcurrency": 2,
  "maxRounds": 8,
  "plan": {
    "title": "模块评审",
    "items": [
      { "id": "P1", "title": "审查两个模块", "owner": "worker", "status": "in_progress", "assignmentIds": ["parser-module", "api-module"], "acceptance": "给出可复核的文件位置与失败条件" },
      { "id": "P2", "title": "核对证据", "owner": "main", "status": "pending", "acceptance": "逐项复核结果并记录结论" }
    ]
  },
  "assignments": [
    {
      "id": "parser-module",
      "task": "审查解析模块的失败路径",
      "profile": "deepseek-api",
      "files": ["src/parser.c"],
      "mode": "report",
      "capabilityIds": []
    },
    {
      "id": "api-module",
      "task": "审查 api 模块的兼容边界",
      "profile": "desktop",
      "files": ["src/api.c"],
      "mode": "report"
    }
  ]
}
```

可在 `agent_job_start` 中传入 `plan` 对象，包含可选的 `title` 和下文所述 `items`。计划在首次派发前写入，对全部 Worker 可见。启动前会校验初始计划和全部 assignment。任何一项订阅、项目、文件、输出模式或能力 ID 无效时，不创建 Buffer，也不启动其他 Worker。当前整个服务最多同时运行 8 个后台 Worker，单个 session 还受 `maxConcurrency` 限制。

Worker 默认有 0 项能力，只接收任务和显式文件，不具有文件、Shell、网络、浏览器、Skill、MCP、插件或再次委派工具。它可以通过带本次随机 `nonce` 的控制块提出 `question` 或 `capability_request`，服务不会解析文本后自动执行任何外部操作。

对同一任务返工时，若回答与上次结果相同，事件会返回 `unchanged: true` 和 `canRevise: false`，主 Agent 应接管。取消指定任务或会话会唤醒对应的长轮询，返回 `cancelled: true` 和空事件列表。

## Doorbell 与主 Agent 决策

后台任务完成、失败、等待问题或等待能力时，会向 doorbell 队列写入事件：

| 事件 | 主 Agent 可用动作 |
| --- | --- |
| `question` | `reply` 或 `takeover` |
| `capability_request` | `approve`、`deny` 或 `takeover`；`approve` 可选附 `grant` 和脱敏结果 |
| `job_result` | `ack`、`feedback` 或 `takeover` |
| `job_failed` | `retry` 或 `takeover` |

主 Agent 调用 `agent_job_wait` 长轮询，默认 15 秒、最大 60 秒。事件领取使用 30 秒默认租约。用 `agent_job_reply` 回传 `eventId` 和当前 `leaseId`。首次领取兼容省略租约编号。过期后必须重领并回传新编号。回执仍在时重复相同决定返回已有结果，冲突决定被拒绝。

`focus` 描述主 Agent 当前工作状态：

- `interruptible`：当前轮是否可被打断。
- `switchCost`：`low`、`medium` 或 `high`。
- `costByKind`：主 Agent 将事件类型映射到 `low`、`medium` 或 `high` 回复成本。

服务综合 `blocking`、等待时长、可选截止时间、回复成本和当前焦点返回 `priorityScore`、`recommendation` 与原因码。建议值只有 `handleNow`、`handleAfterCheckpoint` 和 `queue`。最终是否切换工作由主 Agent 决定，服务不会强行中断主 Agent 的一轮模型思考，也不会按固定业务类型硬编码抢占。

服务默认发送 `info` 级别的不含正文和参数的 `notifications/message`，使用 logger `agent-delegate-doorbell`。客户端通过 `logging/setLevel` 调整最低级别。这只是提醒，`agent_job_wait` 长轮询仍是权威机制。

## Work Buffer、计划表与最终记录

异步会话和启用 Buffer 的工作流会在已授权项目中惰性创建：

```text
<project>/.agent-delegate/
  buffer/<sessionId>/
    manifest.json
    recovery.json
    owner-<pid>-<uuid>
    plan.json
    plan.md
    entries/
    events.jsonl
  reports/
    <timestamp>-<sessionId>.md
```

`.agent-delegate/.gitignore` 会自忽略内容；标准 Git 仓库还会在 `.git/info/exclude` 中幂等增加 `.agent-delegate/`，无需修改项目根 `.gitignore`。主 Agent 与 Worker 都不会获得任意目录读取权。Main Agent 通过 `agent_work_buffer` 读取；Worker 只收到服务按 `shared` 与当前 `assignment` 过滤、受预算限制的上下文包，不能看到其他 Worker 的私有条目。

当前配额：

| 项目 | 上限 |
| --- | --- |
| 单条 entry | 256 KiB |
| 单 session 总量 | 2 MiB / 200 条 |
| 计划表 | 100 项 / 64 KiB |
| 最终记录 | 64 KiB |
| 活跃 session | 8 |
| 默认活跃保留 | 24 小时，读写活动会续期 |
| 最终记录保留 | 最多 20 份 / 30 天 |

主 Agent 在需求串讲与评审后调用 `agent_plan_update`。计划项必须包含 `id`、`title`、`owner`、`acceptance` 和 `status`，并可按 1-to-N 关联 `assignmentIds` 与 `evidenceRefs`。

| 状态 | 图标 |
| --- | --- |
| `completed` | ✅ |
| `pending` | ⏳ |
| `in_progress` | 🔄 |
| `review` | 👀 |
| `blocked` | ⚠️ |
| `failed` | ❌ |
| `skipped` | ⏭️ |

启用 Buffer 的九阶段工作流在 `design_review` 通过并准备进入 `coding` 前，必须已有非空计划表；工作流完成、空闲取消或 MCP 取消通知中止在途 Worker 时，都会自动生成最终记录并清理迭代缓存。异步会话先对结果验收或接管，再调用 `agent_work_finalize` 提供简短总结、完成项、验证结果与风险。服务把计划表、Worker 状态和能力授权摘要合并为一份记录，原子写入成功后才删除 `buffer/<sessionId>`。报告写入失败时 Buffer 保持完整并抛出错误；报告已落盘但删除会话失败时返回 `cleanupPending`。

### 重启后接管

本地未发布版本只接管本机同一用户、同一项目内尚未过期的新记录。以下是 `agent_work_buffer` 的参数示例，路径与 ID 均为示例值。默认订阅未参与时，两个请求都要指定同一个原 `profile`。

```json
{"action":"discover","project":"C:/example/project"}
```

```json
{"action":"recover","project":"C:/example/project","sessionId":"example-id"}
```

使用发现结果中的真实 ID。恢复要求旧进程已退出，原任务各订阅仍允许访问该项目、模型保持一致。无法确定原进程已退出时应保留目录。不要手工改占用标记。旧版缓存缺少授权与事件记录，留在原地供人工核对。

接管后可用 `agent_job_status` 查状态、用 `agent_work_buffer` 的 `list/read` 查计划与证据，并处理待决事件。恢复的事件只允许 `takeover`，已有结果还可以 `ack`。原工作流阶段见返回值的 `workflow`，不能继续调用 Worker。主 Agent 核验完毕后用 `agent_work_finalize` 归档。

## 选择订阅与兼容入口

`agent_status` 返回订阅名和就绪状态。调用 `agent_delegate`、`agent_workflow_start` 或 `agent_job_start` 时可在 assignment/请求中传入 `profile`；省略时使用 `defaultProfile`。

- `agent_delegate` / `agent_revise` 保持原有同步 1-to-1 语义，30 分钟过期、最多三次尝试与两次修订。
- `agent_workflow_*` 保持九阶段同步状态机；有受信任项目时默认开启 Work Buffer，可显式传 `buffer:false` 退出。
- `agent_job_*`、`agent_capability_catalog`、`agent_work_buffer`、`agent_plan_update`、`agent_work_finalize` 提供异步、1-to-N、Doorbell、能力申请与 Buffer。
- 当前不会在失败后自动切换订阅，也不会自动重试或提升优先级。重试、反馈、能力批准与接管都必须由主 Agent 显式决定。

完整转换表、状态机、顺序图和数据流图见 [LLD](lld.md) 与 [架构说明](architecture.md)。

## API 密钥传递

密钥由启动 MCP 进程的客户端环境提供。Codex 安装器会收集配置中所有 `apiKeyEnv` 并写入：

```toml
env_vars = ["DEEPSEEK_API_KEY", "KIMI_API_KEY"]
```

它只传递变量名，不写变量值。以后新增环境变量名时，重新运行 `node setup.mjs install` 刷新列表。Claude Code、Gemini CLI 的传递方式见 [clients.md](clients.md)。

## Git 上传前的隐私检查

每次更新仓库前运行：

```powershell
node scripts/check-privacy.mjs
```

该命令扫描 Git 已跟踪和未被忽略的 Markdown 文件，并检查暂存版本。解压包没有 `.git` 时扫描包内 Markdown。它会拦截用户目录绝对路径、个人邮箱、手机号、常见服务 token、私钥块和凭据赋值格式。它不能发现所有隐私或敏感信息，提交前仍需人工检查。忽略的本地工作纪要、`.agent-delegate` 和 `.local` 不会进入提交。

## 常见错误

| 现象 | 检查 |
| --- | --- |
| `未检测到可用的 DeepSeek Harness 登录或环境变量` | 登录 Harness，或设置指定 API 环境变量后重新运行安装器；失败时不会写入文件。 |
| SHA-256 mismatch | Release ZIP 与校验文件不匹配，停止安装并重新下载。 |
| `默认订阅未就绪` | 检查 `dshCmd` 与登录状态，或 API 环境变量是否非空。 |
| `订阅不存在` | 名称区分大小写，先调用 `agent_status`。 |
| `Work Buffer 需要当前订阅已授权的确切项目根目录` | 把目标项目加入该订阅 `projects`，或设置合法 `defaultProject`。 |
| `能力未在配置 catalog 中声明，不能预授权` | 先声明顶层 `capabilities` 描述符，并由主 Agent 确认来源。 |
| `仍有 Worker 正在运行或等待 Doorbell` | 先完成、取消或接管所有 assignment，再调用 `agent_work_finalize`。 |
| `当前阶段必须提交非空 artifact` | 按 `agent_workflow_step` 返回的阶段说明提交证据。 |
| `进入 Coding 前...计划表` | 调用 `agent_plan_update` 写入非空计划项后再提交 `design_review` 的 `pass`。 |
| `工作流已过期、不存在` | 重启后用 `discover` 查看可接管的 Buffer。无 Buffer 的工作流和已过期的记录不能恢复。 |
| `OUTPUT_LIMIT`、`OUTPUT_TRUNCATED`、`RESPONSE_TOO_LARGE` | 分别表示模型长度限制、明确截断、响应超过 4 MiB。丢弃残缺内容，主 Agent 接管并按独立验收项缩小范围。 |
| `TIMEOUT`、`INCOMPLETE` | 前者表示超时，普通请求默认 360 秒。后者表示 Harness 未确认完成且原因未识别。不能据此认定触顶或未计费。 |
| 文件路径或凭据被拒绝 | 检查项目授权、路径别名、UTF-8、隐藏分量与疑似凭据内容。 |
