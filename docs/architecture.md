# 架构与扩展

## 设计目标

Agent Delegate MCP 把三个变化轴分开处理：

1. 主代理客户端负责生成任务、提供工具入口、验收结果和写入项目。
2. MCP 服务负责协议、权限、材料快照、任务编号、修订次数和统一结果格式。
3. 适配器负责和一个模型服务通信，并把响应转换成纯文本、用量和耗时。

当前默认工作模式是按订阅手动选择。`defaultProfile` 决定省略 `profile` 时的目标，显式 `profile` 可以覆盖本次调用。任何失败都会终止当前任务，调用方决定是否用另一个订阅重新发起。这样可以避免材料在未明确授权时被送往第二家服务商。

## 数据流

```text
Codex / Claude Code / Gemini CLI / 其他 MCP 客户端
                    |
                    | stdio JSON-RPC
                    v
server.mjs  ->  协议与工具定义
                    |
                    v
lib/profiles.mjs  ->  配置校验、订阅选择、适配器分派
                    |
                    v
lib/materials.mjs  ->  项目授权、文件选择、UTF-8/大小/凭据检查、材料快照
                    |
          +---------+---------+
          |                   |
          v                   v
lib/harness.mjs          lib/chat.mjs
DeepSeek Harness 登录     OpenAI 兼容 Chat Completions
          |                   |
          +---------+---------+
                    |
                    v
lib/review.mjs  ->  交付格式、临时文件、同一 route 的修订状态
```

## 模块职责

| 文件 | 职责 | 更换后端时是否需要修改 |
| --- | --- | --- |
| `server.mjs` | stdio JSON-RPC、MCP 生命周期、三个工具、取消与单任务限制 | 通常不需要 |
| `lib/profiles.mjs` | 校验配置、选择订阅、把请求交给适配器 | 仅新增适配器时增加一行注册 |
| `lib/chat.mjs` | Chat Completions 请求、Bearer 鉴权、响应和错误边界 | 不复用，作为独立适配器 |
| `lib/harness.mjs` | 启动官方 DeepSeek Harness 无头进程并解析事件流 | 不复用，作为独立适配器 |
| `lib/materials.mjs` | 文件权限、信任根目录、内容检查、提示词与结果交付 | 通常不需要 |
| `lib/review.mjs` | 最多三轮验收修订、过期和淘汰、并发占用、原订阅锁定 | 通常不需要 |
| `setup.mjs` | Codex 安装、升级、卸载、离线握手与配置预设 | 不需要 |
| `lib/worker.yml` | Harness 只读配置隔离 | 只在 Harness 协议变化时修改 |

## 适配器契约

每种订阅类型映射到 `lib/profiles.mjs` 中的适配器对象：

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

`job` 至少包含 `prompt`、`mode`、`bytes`、`count`、`profile` 和 `model`。适配器必须：

- 只发送任务与材料给当前 `profile`。
- 遵守传入的 `AbortSignal` 和超时。
- 限制响应大小，拒绝非预期工具调用、截断结果或空结果。
- 不把上游错误正文、密钥、推理过程或临时路径写入返回值与错误信息。
- 返回 `{ text, usage, elapsedMs }`。`usage` 字段可省略。
- 不在内部重试或切换到另一个订阅。

新增不同协议服务的步骤：

1. 新建 `lib/<name>.mjs`，导出统一适配器对象。
2. 在 `lib/profiles.mjs` 的 `adapters` 映射中加入类型名。
3. 更新配置校验、示例配置和客户端文档。
4. 在 `setup.mjs` 的 `files` 清单加入新文件。
5. 增加使用本地模拟端点的路由、取消、超时、错误脱敏与输出上限测试。
6. 用 `node --test` 和 `node setup.mjs check` 验证，再决定是否做真实服务联网测试。

这套接口不要求为每家服务新增一个 MCP 工具。客户端始终只看到三个 `agent_*` 工具。

## 订阅与权限

一个订阅包含：

- `type` 和 `model`，二者都必填。
- `projects`，是该订阅允许读取的本地绝对路径集合。
- `defaultProject`，是带文件调用且未显式传 `project` 时使用的路径，必须属于 `projects`。
- Chat Completions 独有的 `baseUrl`、`apiKeyEnv` 和可选 `maxTokens`。

没有配置文件且未设置 `AGENT_DELEGATE_CONFIG` 时，Codex 安装路径会使用内置的 `desktop` 订阅，并把项目授权交给 Codex 自己的已信任项目表。一旦创建配置文件，就必须显式填写 `projects`。这使 Claude Code、Gemini CLI 和其他客户端不依赖 Codex 的信任格式。

文件路径执行以下检查：

- 只接受项目内明确的相对路径，拒绝通配符、绝对路径和隐藏路径分量。
- 拒绝符号链接、目录联接、硬链接、非普通文件和 Windows 设备名。
- 要求 UTF-8，拒绝 NUL 和常见凭据格式。
- 最多 160 个文件，任务与材料编码后合计最多 768 KiB。

这些措施是减少误操作的边界检查。调用方仍负责判断材料是否可以发送给目标服务商。

## 修订与失败语义

`agent_delegate` 创建任务编号并保存原始路由与提示词快照。`agent_revise` 只能引用该编号，追加验收反馈和上一版输出，不重新读取源文件，也不接受新的 `profile` 或 `files`。

每个编号最多执行三次，即首次交付与两次修订。以下情况关闭编号：

- 修订输出与上一版在去除首尾空白、统一换行后完全相同。
- 请求被取消、超时、出现传输错误或适配器失败。
- 使用次数达到三次。
- 三十分钟过期、被第九个任务淘汰，或 MCP 进程重启。

服务一次只执行一个任务。并发请求会立即返回忙错误，不排队。这是 v2 的明确行为，便于控制费用和取消语义。

## 客户端与升级兼容

v2 的公开 MCP 注册名和工具名为 `agent_delegate`、`agent_status`、`agent_revise`。v1 的安装目录为 `~/.codex/codex-to-dsh`，配置键为 `codex_to_dsh`，工具名为 `dsh_*`。

安装 2.0 时，安装器会：

- 校验旧目录拥有自己的管理标记，拒绝接管陌生目录。
- 迁移托管的运行文件到 `~/.codex/agent-delegate`。
- 将配置和已有托管协作规则块迁移到新名称。
- 在验证或写入失败时恢复旧文件、旧配置和旧规则。

新服务进程仍可识别当前活跃会话缓存中的 `dsh_*` 调用，但新工具清单只列出 `agent_*`。没有为不同客户端维护多份服务端实现。

## 安全边界

- 所有适配器都运行在调用方本机。服务没有 HTTP 监听端口或后台守护进程。
- Chat Completions 仅允许 HTTPS，或 `127.0.0.1`/`[::1]` 的 HTTP 测试端点，拒绝重定向。
- 配置文件拒绝未知字段，避免用户误写 `apiKey` 或请求头密钥。
- 密钥只从环境变量读取。Codex 的 `env_vars` 只保存变量名。
- 长输出写到当前用户系统临时目录，使用随机名称和独占创建。调用方使用后应删除。
- 当前凭据检测是正则规则，不是完整的敏感信息分类器。它不能识别所有秘密或个人数据。

## 兼容性约束

- Node.js 22 及以上，无需安装第三方 npm 依赖。
- Chat Completions 适配器可在 Windows、Linux 和 macOS 使用。
- Harness 适配器目前只支持 Windows 版 DeepSeek Harness Desktop，并依赖当前桌面端的 `dsh.cmd` 与无头 profile 布局。
- MCP 工具输入、输出字段与限制属于公开接口。更改时需要提升主版本或保留兼容层。
