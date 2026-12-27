# 架构与扩展

完整接口、业务流、数据结构与三张 LLD 图见 [lld.md](lld.md)。本文说明代码边界和扩展位置。

## 目标与不变量

Agent Delegate MCP 把三件容易耦合的事分开：

1. **主客户端**决定目标、验收、写文件和执行命令。
2. **MCP 服务**负责协议、权限、快照、订阅路由、工作流状态和统一结果。
3. **Provider Adapter**只负责与一种模型服务通信。

无论更换主客户端、模型或 API，以下不变量保持不变：

- Worker 没有文件、命令、网络或再次委派工具。
- 只把明确选择的文件和任务发送给当前订阅。
- 订阅在任务或工作流启动后锁定，失败不静默切换。
- 适配器返回纯文本、用量和耗时；主 Agent 独立验收后才采用。
- 密钥只从环境变量读取，配置文件、日志和工具响应都不保存密钥值。

## 模块边界

| 文件 | 职责 | 扩展时需要修改吗 |
| --- | --- | --- |
| `server.mjs` | stdio JSON-RPC、MCP 生命周期、七个工具、单执行槽与取消 | 新工具或协议能力时 |
| `lib/profiles.mjs` | 配置校验、订阅选择、路由与适配器分派、材料快照入口 | 新适配器增加一行注册 |
| `lib/materials.mjs` | 项目授权、文件检查、输入快照、提示词组装、结果交付 | 新权限规则时 |
| `lib/chat.mjs` | OpenAI 兼容 `/chat/completions` 适配器 | 无关 |
| `lib/harness.mjs` | DeepSeek Harness Desktop 只读无头适配器 | 无关 |
| `lib/review.mjs` | 一对一委派的任务编号、三轮上限与材料快照修订 | 无关 |
| `lib/workflow.mjs` | 可选开发工作流、阶段转换、次数和内存状态 | 新工作流定义时 |
| `setup.mjs` | 自动探测、配置生成、安装、迁移、校验和回滚 | 新客户端安装方式时 |
| `install.ps1` | Release 下载、摘要校验、临时解压与统一入口 | 发布渠道变化时 |

## 调用路径

```text
MCP Client
  -> server.mjs
     -> router.prepare() 或 router.snapshot()
        -> profiles.mjs 选择并锁定 profile/model
        -> materials.mjs 校验权限并形成不可变输入
     -> 一对一：review.mjs 管理 taskId 与两次返工
        或 工作流：workflow.mjs 管理 runId、九阶段与回退
     -> router.run()
        -> harness.mjs 或 chat.mjs
     -> deliver() 写长结果临时文件或返回短文
  -> MCP 响应
```

`router.run` 只选择适配器，不包含工作流逻辑。`workflow.mjs` 只使用路由、快照、适配器结果与状态表，不直接读文件或访问网络。

## 适配器契约

`lib/profiles.mjs` 的 `adapters` 是唯一注册表。每个适配器导出：

```js
{
  fields: ['adapter', 'specific', 'options'],
  validate(profile) {},
  status(profile, { shim }) {
    return { provider: 'name', ready: true };
  },
  async run(job, profile, { shim, signal, timeoutMs }) {
    return { text, usage, elapsedMs };
  }
}
```

适配器必须：

- 只连接当前 `profile`，遵守 `AbortSignal` 和超时。
- 限制响应大小，拒绝重定向、工具调用、截断、空结果和异常角色。
- 不回传上游错误正文、密钥、推理内容或临时路径。
- 不重试、不降级、不切换到其他订阅。
- 返回纯文本 `text`、标准化后的 `usage` 与 `elapsedMs`。

新增协议时，新建 `lib/<name>.mjs`，在 `profiles.mjs` 注册类型，加入 `setup.mjs` 安装清单，并补齐模拟接口的取消、超时、错误脱敏和输出上限测试。客户端仍然只看到同一组 `agent_*` 工具。

## 订阅与材料边界

订阅由 `type`、`model`、`projects`、可选 `defaultProject` 和适配器字段组成：

- `harness` 可配置 `dshCmd`，把安装器检测到的本地 `dsh.cmd` 固定在订阅内。旧版位置参数只为升级兼容保留。
- `chat-completions` 配置 `baseUrl`、`apiKeyEnv` 和可选 `maxTokens`。
- 新建配置由统一安装器自动填写 `projects`。没有配置文件的旧入口仍可沿用 Codex 信任表，但新接口不再依赖它。

一次任务或工作流启动时，`materials.mjs` 读取明确文件的快照。后续返工或工作流阶段只使用快照，不重新读取磁盘。项目授权、UTF-8、隐藏分量、链接、硬链接、设备名、凭据模式和 768 KiB 输入上限都在发送前完成。

## 两种协作模式

**一对一委派**保留在 `agent_delegate` 与 `agent_revise`。每个 taskId 最多三轮，状态 30 分钟过期、保留最近八项。适用于日志分析、单个草稿和独立调查。

**开发工作流**由 `agent_workflow_*` 四个工具提供，定义见 [lld.md](lld.md)。它固定了阶段、执行者、回退表和 Worker 三次上限，并更新当前产物引用。状态只在当前进程内存保存，24 小时过期。工作流不会自动把候选 diff 写入项目，文件和命令操作始终由主 Agent 执行。

## 安装与隔离

`setup.mjs install` 一次完成配置探测、落盘、Codex 注册和离线握手：

- `--mode auto`：Harness 与 API 都存在时生成 `multi`，仅 Harness 生成 `desktop`，仅 API 生成 `api`，都没有则零写入失败。
- 已存在配置时只读取，不覆盖、不重新排列订阅。
- 新配置在验证或注册失败时由本次安装回滚，仅删除本次创建且未被修改的文件。
- `CODEX_HOME` 决定 Codex 配置和运行目录。`AGENT_DELEGATE_CONFIG` 决定订阅配置。自动化测试同时指向临时目录，不得修改正式配置。
- `install.ps1` 校验 ZIP 的 SHA-256 后才执行 `setup.mjs`，自身不保存密钥，也不扫描项目。

## 兼容策略

- 2.1 保留 `agent_status`、`agent_delegate`、`agent_revise` 的既有语义。
- v1 的 `codex_to_dsh` 配置、`codex-to-dsh` 目录和托管规则在安装时迁移。
- v2 通过位置参数注册的 Harness 路径会在升级时保留；新安装只使用 profile 内的 `dshCmd`。
- 可修订任务的 30 分钟与工作流的 24 小时是两套独立生命周期。
- 上库转测、DTS、跨进程持久化、自动订阅优先级切换属于后续版本。
