# 2.0 审核与验证记录

日期为 2026-12-27。本记录基于实际读取的源码、压缩包内容、命令输出和客户端连接结果。未运行的部分会明确标出。

## 审核结论

原 1.1 版本能够在本机使用。重构前 15 项测试、离线 MCP 握手和真实 DeepSeek Harness 算术自检均通过。原实现已经具备明确文件选择、项目信任、凭据误发拦截、取消、修订上限、安装回滚和卸载保护，这些安全边界在 2.0 中保留。

需要重构的原因集中在扩展性和发布体验：

- 运行、工具和配置名称绑定 Codex 与 DeepSeek Harness。
- 模型名与账号服务写死，无法通过配置切换其他兼容模型或 API。
- Windows 启动器写死开发机项目路径。
- 安装默认自动发起收费联网请求。
- 旧安装默认修改全局协作规则。
- 文档只描述 1.1，缺少订阅配置、客户端接入和扩展边界。
- 源码尚未纳入 Git，也没有 GitHub 发行包。

## 原压缩包内容

原项目根目录的 `CodexToDS.zip` 已改名为本地备份 `.local/CodexToDS-1.1.0.zip`。它是 1.1 源码快照，不含额外可执行程序或密钥。

| 项目 | 记录 |
| --- | --- |
| 大小 | 27,861 字节 |
| SHA-256 | `3149BC68BBFBCAC7D53DCF5FC8031080C3876028B5F1259FA1C4E0AABD10A149` |
| 文件数 | 11 |
| 内容 | `AGENTS.md`、`bridge.mjs`、`review.mjs`、`server.mjs`、`setup.mjs`、`worker.yml`、`README.md`、`Install.cmd`、`Uninstall.cmd`、`test/bridge.test.mjs`、`test/review.test.mjs` |

解压后的 11 个文件与重构前目录中的同名文件逐一哈希一致。压缩包现在只保留为本地回滚备份，已被 `.gitignore` 排除，不进入 GitHub 提交和发行包。

旁边的 `Project/DSH_CODEX_PLUGIN` 是反向调用 Codex 的 Harness 插件，不属于本仓库的发布范围。没有把该插件合并进 Agent Delegate MCP，以避免双向递归调用和扩大权限范围。

## 已修复的问题

| 原问题 | 2.0 处理 |
| --- | --- |
| 只能使用 `deepseek-flash` 与桌面登录 | 增加命名订阅与适配器分派，同一模型可通过 Harness 或 Chat Completions 访问，也可切换其他兼容模型。 |
| API、模型、DeepSeek 与工具名相互耦合 | 工具改为 `agent_delegate`、`agent_status`、`agent_revise`，适配器通过统一对象接入。Chat Completions 的模型 ID 完全来自配置。 |
| 启动器写死开发路径 | `Install.cmd`、`Uninstall.cmd` 只使用解压目录中的入口。 |
| 安装默认自动联网计费 | `node setup.mjs install` 默认只做离线握手与就绪检查。真实调用改为显式 `--live`。 |
| 新安装默认修改全局规则 | 自动委派规则改为 `--auto-delegate` 显式启用。已有旧托管规则在升级时迁移。 |
| 旧配置名和旧运行目录难扩展 | 迁移到 `[mcp_servers.agent_delegate]` 与 `~/.codex/agent-delegate`。安装器校验旧管理标记并支持回滚。 |
| 旧密钥检查漏掉常见 `TOKEN=...` | 扩展为匹配 `api_key`、`token`、`password` 等赋值形式，并继续拒绝 NUL、私钥、常见平台令牌和带账号的 URI。 |
| API 响应边界不完整 | 拒绝重定向、HTTP 错误、工具调用、空内容、非 `stop` 截断、超限响应以及含密钥原文的答复。 |
| README 与实现不一致 | 重写主文档，并增加配置、客户端、架构、路线图和安全说明。 |

## 当前实现边界

以下限制是有意保留或尚未实现的边界，不应被理解为已完成功能。

- 凭据正则只能覆盖常见形式，无法识别无标签的任意秘密、公司内部标识或个人隐私。它不是数据防泄漏产品。
- 默认路由为手动订阅选择。限流、余额不足、超时或协议错误都会停止，不会自动切换。
- 每次 MCP 进程只执行一个任务，没有排队或跨重启的持久任务记录。
- Chat Completions 适配器只支持非流式 `/chat/completions` 与 `max_tokens`。OpenAI Responses、Anthropic Messages、Gemini 原生 API 或其他专有认证需要新增适配器。
- Chat Completions 用本机模拟服务验证了请求格式、鉴权头、限流、重定向、超时、取消和输出边界。没有使用真实第三方 API 密钥，也没有验证付费额度变更。
- Harness 适配器只支持 Windows DeepSeek Harness 桌面端当前安装结构。官方 CLI 布局变化时需要更新该适配器。
- 文件与任务编码后上限为 768 KiB。首次请求接近上限时，修订可能因没有空间附加历史输出而停止，调用方需要拆分或接管。
- 长草稿、补丁和长报告会写到当前用户临时目录，调用方应审查并删除。
- 没有配置文件和 `AGENT_DELEGATE_CONFIG` 时，内置 Harness 订阅沿用 Codex 信任表。显式配置文件要求列出每个订阅的 `projects`。

## 自动化与联网验证

| 检查 | 结果 | 覆盖范围 |
| --- | --- | --- |
| `node --test` | 26 项通过 | 配置与预设、模拟 API 路由、跨订阅隔离、权限、凭据拦截、响应边界、取消、安装回滚、旧版迁移和三轮修订。 |
| `node setup.mjs check` | 通过 | 真实 stdio 握手、三个工具清单、默认 Harness 就绪检查，未调用模型。 |
| `node server.mjs --live` | 通过 | 真实 DeepSeek Harness 登录、随机算术、结果比对和用量返回。 |
| Codex CLI 0.180.0-alpha.5.1 | 通过 | App Server 实际启动服务并返回 `agent-delegate-mcp 2.0.0` 与三个工具。 |
| Claude Code 2.1.358 | 通过 | 隔离配置目录、受信任测试目录，`claude mcp list` 显示 Connected。 |
| Gemini CLI 0.74.1 | 通过 | 临时受信任工作区，`gemini mcp list` 显示 Connected。 |
| `npm pack --dry-run` | 通过 | 安装文件、运行文件、README、LICENSE、文档与示例；不包含测试、`.github`、`.local`、AGENTS 或备份压缩包。 |

DeepSeek Harness 的模拟集成测试会在未安装桌面端的环境中跳过真实进程测试，其余逻辑测试继续运行。GitHub Actions 在 Linux 与 Windows、Node.js 22 与 24 上执行，不提供真实账号。

## 发布检查

- 仓库在审核时保持 GitHub Private。内容、许可证和发行包由用户确认后再决定是否公开。
- 首次公开前应确认 GitHub Actions 已通过、Release 校验值已生成，并检查仓库中没有本地配置或临时测试目录。
- `.local/`、`dist/`、`AGENTS.md`、环境文件和压缩包都被 Git 忽略。
- 依赖只使用 Node.js 22 以上标准库，没有第三方运行时依赖或安装脚本。
- 许可证为 MIT，允许复用、修改、再分发和商用。
