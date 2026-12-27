# 2.1 审核、反串讲与验证记录

日期为 2026-12-27。本记录基于公开项目源码、真实 DeepSeek 反串讲与 LLD 草稿、独立文档/代码评审、隔离安装器和客户端连接结果。

## 审核结论

2.0 的一对一委派与适配器边界可以复用，但缺少两种能力：

- 没有把“需求串讲、反串讲、设计、评审、Coding、Review、自验证、联调”固定为状态机，主 Agent 只能靠对话记忆维持流程，容易重复派任务、遗漏产物或跳过验收。
- 安装仍需要先理解并执行多个配置步骤，Harness 的命令路径也通过通用 MCP 位置参数泄漏到核心入口。

2.1 在保持 `agent_status`、`agent_delegate`、`agent_revise` 兼容的基础上，新增独立工作流层和统一安装入口。核心路由、材料快照和适配器契约未被工作流代码侵入。

## 开发过程

本次按目标开发流程执行：

1. 主 Agent 整理需求，说明接口、业务流、数据结构、隔离测试和统一安装目标。
2. DeepSeek 根据精简需求简报对现有源码做反串讲，指出 shim 位置参数、taskId 级次数与回退冲突、安装隔离和 README 问题。
3. 独立评审分别细化工作流状态机、安装器边界和 GitHub 展示结构。
4. DeepSeek 生成 `docs/lld.md` 草稿，内容包括接口表、转换表、数据结构及上下文图、顺序图、数据流图。
5. 代码评审发现 4 个 LLD 阻断点，先修正取消语义、主阶段产物规则、产物限额和图职责，再开始 Coding。
6. Coding Review 又发现 v2 托管文件所有权、错误摘要、版本校验、清理顺序和 `files: null` 边界，均修复并加测试。
7. 所有验证使用临时 `CODEX_HOME`、`AGENT_DELEGATE_CONFIG` 或临时项目目录；正式 Codex 配置保持原状。

## 主要设计与修正

### 工作流独立层

- 九个阶段固定执行者和产物；主 Agent 独占写文件、执行命令、测试与验收。
- 失败只能沿 LLD 中的表内路径回到上游；非法跳转不消耗次数。
- Worker 次数按 `(runId, stage)` 累计，最多 3 次；总转换最多 24 次。
- run 启动时固化 task/files 快照与 profile/model；后续不重读磁盘或切换路由。
- 产物单个最多 256 KiB、单 run 历史产物最多 1 MiB，组装提示仍受 768 KiB 输入上限约束。
- 状态只在当前进程内存保留最近 8 个 run，24 小时过期；没有隐式持久化。
- `agent_workflow_cancel` 只取消空闲 run；在途 Worker 由 MCP 取消通知中止。
- 工作流错误状态只保存固定安全摘要，不把底层异常路径或上游正文返回给客户端。

### Harness 与配置解耦

- Harness profile 支持 `dshCmd`，新安装和手动配置不再把 `dsh.cmd` 作为通用 MCP 位置参数。
- v2 通过位置参数注册的 Harness 路径在升级时被解析并保留。
- v2 运行目录 marker 与 v2.1 文件清单分开处理。升级时若发现用户自行创建的 `lib/workflow.mjs`，安装器拒绝覆盖；因此 marker 提升到 `agent-delegate 3`。
- 旧 v1 的配置、目录和托管规则迁移路径仍保留。

### 统一安装

- `install.ps1` 下载同标签 ZIP 与 `SHA256SUMS.txt`，校验后临时解压，再调用 `setup.mjs install --mode auto`。
- 自动模式规则为：Harness+API -> `multi`，仅 Harness -> `desktop`，仅 API -> `api`，都无则零写入失败。
- 已有 `config.json` 不覆盖；首次创建并验证成功的配置在注册或握手失败时自动回滚。
- `CODEX_HOME`、`AGENT_DELEGATE_CONFIG` 决定写入目标；普通项目当前目录可在统一安装时成为默认项目，包目录、主目录和磁盘根目录不会自动授权。
- 发布版本号只接受语义化版本格式，避免路径穿越进入 ZIP 名或解压目录。

### GitHub 展示

- 新增 SVG 横幅、CI/Release/License/Node 徽章与产品叙事。
- README 说明 Agent 是什么、为何拆主 Agent 与 Worker、工作如何流转、如何一行安装以及安全边界。
- 完整配置与验证细节留在 docs；三张 LLD 图放在 `docs/lld.md`。
- GitHub Actions 在 Windows 额外构建临时 ZIP，并用隔离配置实际执行管道路径的 `install.ps1`。

## 实际验证

| 检查 | 结果 |
| --- | --- |
| `node --test` | 42 项全部通过，覆盖工作流、自动安装、回滚、升级、权限、适配器与旧版迁移。 |
| 无 Harness 环境回归 | 40 项通过，2 项 Harness 相关集成测试按预期跳过，0 失败。 |
| 真实 DeepSeek 反串讲 | 在隔离测试配置下完成，更新为反串讲后的需求与 LLD 修正。 |
| 真实工作流 Harness 调用 | 从需求串讲进入反串讲，自动推进到需求对齐；产物 258 字符，耗时约 6.5 秒。 |
| Codex CLI 0.180.0-alpha.5.1 | App Server 返回 `agent-delegate-mcp 2.1.0` 与全部七个工具。 |
| Claude Code 2.1.358 | 受信任临时目录中 `claude mcp list` 显示 Connected。 |
| Gemini CLI 0.74.1 | 临时受信任工作区中 `gemini mcp list` 显示 Connected。 |
| `install.ps1` 直接调用 | 临时 ZIP、临时项目、临时配置和临时 `CODEX_HOME` 安装成功。 |
| `install.ps1` 管道调用 | 通过 `Get-Content ... | Invoke-Expression` 安装成功，模拟一键下载执行入口。 |
| 错误校验值 | 安装退出码 1，配置与运行目录均未创建。 |
| 正式配置保护 | 上述隔离测试前后，用户正式 `config.toml` 与 `AGENTS.md` 哈希完全相同。 |

真实 Harness 工作流测试只发送了合成任务与简短需求简报。Chat Completions 仍使用本机模拟服务验证请求、鉴权、限流、重定向、超时、取消和输出边界，没有使用真实第三方 API 密钥。

## 已知边界

- 默认仍是手动订阅选择，不自动按优先级或额度切换。
- 工作流不跨 MCP 进程持久化；重启、24 小时过期或容量淘汰后需重新开始。
- 一个 run 暂时只锁定一个 Worker profile，尚未提供“阶段 -> 订阅”映射。
- 工作流不会自动应用 diff，主 Agent 必须在 Coding Review 后自行应用并运行真实测试。
- Harness 适配器只支持 Windows DeepSeek Harness Desktop 当前安装布局。
- Chat Completions 仅支持非流式 `/chat/completions` 与 `max_tokens`。
- 常见凭据正则和路径规则不能替代人工确认授权范围。
- 上库转测、DTS、持久队列、流式输出和跨平台 Harness 留在路线图。
- `package.json` 保持 `private: true`；本版通过 GitHub Release 分发，未发布 npm。
