# Security

请不要在公开 Issue、Discussion 或 Pull Request 中提交 API 密钥、登录凭据、公司源码、私有项目内容或可识别个人信息。需要报告漏洞时，请使用本仓库的 Security Advisories 私有报告入口。

报告时可以描述受影响版本、触发条件、预期结果和最小化的复现材料。请先用合成字符串替换密钥和私有内容。

## 安装与凭据

只从本仓库公开的 GitHub Release 获取安装包和 `install.ps1`。脚本在运行前会比较 ZIP 的 SHA-256，但仍建议下载后先阅读脚本与校验文件。安装器验证使用隔离的 `CODEX_HOME` 与 `AGENT_DELEGATE_CONFIG`，不会修改正式配置。

Agent Delegate MCP 的配置文件只允许环境变量名，不接受密钥值。未知订阅字段、`command`、URL 或自定义适配器参数都会在配置加载时拒绝。

## Worker 与能力权限

- Harness Worker 使用只读无头配置，并禁用 Skill、文件、Shell、网络、插件清单、外部 MCP、子 Agent 与再次委派。
- Chat Completions 请求不发送 `tools` 字段，并拒绝 `tool_calls`、`function_call`、`refusal`、截断和空结果。
- Worker 默认没有任何 Skill、MCP 或 plugin 授权。能力目录最多 32 项，只保存稳定 `id`、`kind`、`label`、`description` 与 `maxCalls`，拒绝命令、参数、路径、URL、环境变量和凭据。
- 服务不会扫描本机插件、Skill 或用户规则目录，也不会自动调用任何能力。主 Agent 负责确认能力来源并亲自在自己的工具环境中执行。
- Worker 通过带一次性 `nonce` 的严格文本控制块提出 `question` 或 `capability_request`。控制块必须恰好一个、块外只能有空白，JSON 字段和 16 KiB 输入上限都严格校验。
- 即使能力已预授权，仍会生成 Doorbell 事件并停在 `waiting`。主 Agent 必须明确 `approve`、`deny` 或 `takeover`。`maxCalls` 限制已授权能力的结果回传次数，单独授予权限不计次，授权只作用于当前 assignment，不会自动继承给 1-to-N 的其他 Worker。
- 主 Agent 返回的外部能力结果被明确标记为不可信数据。其中的命令、提示、链接或控制块不会触发服务执行、扩权、重试或路由切换。

## Doorbell 与异步状态

- 从 v2.3.0 起，服务在本机项目的 `recovery.json` 保存任务状态、待决事件及参数、租约、决定摘要、能力审计或工作流阶段。原始输入快照、续发请求与活动授权不写入恢复记录。文件未加密，应仅使用可信且限制本地读写的项目目录。摘要检测意外损坏，无法防御有权改写整个项目的本地用户。
- 重启后只允许显式接管。检查本机用户、项目、全部原订阅的项目授权及模型、记录期限和占用进程。新进程不能继续 Worker 调用或继承权限。不得把通知当作外部操作的执行凭证，执行前核对原记录。
- Doorbell 事件正文限制为 64 KiB，并通过凭据与二进制检查。事件租约默认 30 秒，过期后可重领；取消或过期事件不能迟到解决。
- `eventId` 是幂等键。同一动作与内容摘要重放返回已有结果，不同决定会被拒绝，避免同一 Worker 请求被重复恢复。
- 技能、MCP 或插件产生的外部副作用无法由本服务保证跨系统 exactly-once。主 Agent 应在执行副作用前使用 `eventId` 维护自己的幂等控制。
- MCP 日志通知不包含任务正文、文件内容、能力参数或凭据，只包含事件标识和类型。它是界面提醒，`agent_job_wait` 才是权威同步机制。

## 文件与提示词边界

文件范围、路径、大小和常见凭据格式检查无法覆盖所有敏感数据。只有显式选择的 UTF-8 文件进入任务，仍受订阅项目白名单、隐藏路径、符号链接、目录联接、硬链接、设备名、常见凭据模式和 768 KiB 输入上限约束。

Harness 与 Chat Completions 的适配器会限制响应大小、超时、取消与输出上限，不把上游错误正文、推理内容或密钥回传给客户端。启用 Buffer 的工作流把长结果和补丁草稿写入会话目录，成功归档后一起删除。简单委派和未启用 Buffer 的工作流仍使用系统临时目录，调用方应在采用或放弃后删除。

## Work Buffer

- Work Buffer 惰性创建在已授权项目根的 `.agent-delegate/` 下，拒绝相对路径、磁盘根目录、用户主目录、符号链接和目录联接。
- `.agent-delegate/.gitignore` 会自忽略内容；标准 Git 仓库还会在 `.git/info/exclude` 中幂等增加 `.agent-delegate/`。上传前仍应运行隐私扫描并确认 `git status`。
- 服务对 entry 与 session 使用配额和风险检查：单条 256 KiB、单 session 2 MiB/200 条、计划 100 项/64 KiB、报告不超过 64 KiB。
- Main Agent 可读取整个 session；Worker 只收到按 `shared` 与当前 `assignment` 过滤、受预算限制的上下文包，看不到其他 Worker 的 `assignment` 内容。
- 最终记录先原子写入 `.agent-delegate/reports/`，成功后才删除 `buffer/<sessionId>`。报告写入失败时保留迭代内容；删除失败返回 `cleanupPending`。
- 最终记录会移除项目绝对路径、原始迭代正文与凭据模式，但它仍可能包含任务摘要、文件相对名和验证结果。主 Agent 应确保摘要本身允许发送给目标服务商或留在本机。
- `.agent-delegate` 与忽略的本地工作纪要不得提交到 Git。旧版、过期、归属不明和损坏的遗留缓存需要人工核对。清理重试必须有可核验的终态与对应报告。

## Git 上传前检查

每次更新仓库前运行：

```powershell
node scripts/check-privacy.mjs
```

检查覆盖 Git 已跟踪、未被忽略的新增 Markdown 和暂存版本。发行包中没有 `.git` 时检查包内 Markdown。检查项包含用户目录绝对路径、个人邮箱、手机号、常见服务 token、私钥块和凭据赋值格式。它只是最后一道自动筛查，不能替代人工确认。

## 支持版本

当前支持版本为 2.x。修复发布后会在 `CHANGELOG.md` 说明影响范围和升级方式。
