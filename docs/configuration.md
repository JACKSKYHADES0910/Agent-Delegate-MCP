# 订阅配置

配置文件默认位于 `~/.agent-delegate/config.json`，Windows 上通常是 `C:\Users\<用户名>\.agent-delegate\config.json`。设置 `AGENT_DELEGATE_CONFIG` 可以改用其他本地绝对路径。文件按 UTF-8 读取，允许 BOM。

配置只保存非秘密的路由信息。API 密钥放在环境变量中，字段 `apiKeyEnv` 保存变量名。未知字段会被拒绝，避免把 `apiKey`、`authorization` 等敏感内容误写入配置。

## 两个初始化预设

```powershell
node setup.mjs init api
```

生成一个默认名为 `api` 的 DeepSeek API 订阅，使用：

- `baseUrl`: `https://api.deepseek.com`
- `apiKeyEnv`: `DEEPSEEK_API_KEY`
- `model`: `deepseek-flash`
- `projects`: `[]`

```powershell
node setup.mjs init multi
```

生成 `desktop` 和 `api` 两个订阅，默认订阅为 `desktop`。生成后可按需编辑。

两个命令都不会覆盖已有配置。目标文件已经存在时，命令会失败并保留原文件。生成后建议先运行 `node server.mjs --check`。如果默认订阅是 Harness，还需要本机存在登录状态和桌面端命令。没有配置文件和 `AGENT_DELEGATE_CONFIG` 时，服务使用内置的单订阅 `desktop`，模型为 `deepseek-flash`，项目授权沿用 Codex 的已信任项目表。

## 完整字段

顶层只接受两个字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `defaultProfile` | 字符串 | 必须是 `profiles` 中的键。省略工具参数 `profile` 时使用它。 |
| `profiles` | 对象 | 至少一个命名订阅。 |

每个订阅都接受：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | `harness`、`chat-completions`，或以后新增的已注册适配器。 |
| `model` | 是 | 供应商接受的模型 ID，最多 160 字符，可包含字母、数字、点、下划线、冒号、斜线和连字符。 |
| `projects` | 否 | 本地绝对路径数组。默认为空数组，此时拒绝读取文件。 |
| `defaultProject` | 否 | 带 `files` 调用且未传 `project` 时使用的路径，必须出现在 `projects` 中。 |

`chat-completions` 额外接受：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `baseUrl` | 是 | API 基址。允许 HTTPS，或仅 `127.0.0.1`、`[::1]` 的 HTTP。禁止账号、查询参数、片段和末尾的 `/chat/completions`。 |
| `apiKeyEnv` | 是 | 大写环境变量名，例如 `DEEPSEEK_API_KEY`。服务端自动添加 Bearer 头。 |
| `maxTokens` | 否 | 每次响应的输出上限，1 至 32768 的整数。默认 `report` 为 8192，`draft`/`patch` 为 32768。 |

`harness` 不接受上述三个字段，也不支持在配置中直接设置推理强度。当前 Harness 覆盖层固定使用高推理强度。

订阅名支持中文和 Unicode 字母或数字开头，后续可包含空格、点、下划线、连字符，最多 64 个字符，首尾不能有空格。名称区分大小写。

## 多订阅示例

```json
{
  "defaultProfile": "deepseek-api",
  "profiles": {
    "deepseek-api": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-flash",
      "projects": [
        "D:\\Project\\Example"
      ],
      "defaultProject": "D:\\Project\\Example"
    },
    "deepseek-pro": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-v4-pro",
      "maxTokens": 16384,
      "projects": [
        "D:\\Project\\Example"
      ]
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
      "projects": [
        "D:\\Project\\Example"
      ]
    }
  }
}
```

这个示例展示命名订阅和显式选择。DeepSeek 模型别名来自 2026-12-27 的公开文档。Kimi 条目依据其公开的 Chat Completions 基址与模型名编写，本项目没有使用真实 Kimi 密钥做线上验证。服务商可能调整模型名、参数或额度，使用前应以官方文档和一次小额验证为准。

## 调用时选择订阅

查看订阅和本地状态：

```json
{
  "name": "agent_status",
  "arguments": {}
}
```

指定一个订阅：

```json
{
  "name": "agent_status",
  "arguments": {
    "profile": "deepseek-pro"
  }
}
```

执行任务时使用同名参数：

```json
{
  "name": "agent_delegate",
  "arguments": {
    "profile": "kimi",
    "task": "检查这段错误信息，列出仍需验证的假设。",
    "mode": "report"
  }
}
```

省略 `profile` 时使用 `defaultProfile`。当前版本不会在失败后自动换成其他订阅。`agent_revise` 不能更换首次任务的订阅或文件集合。

## 项目范围

Chat Completions 订阅和非内置 Harness 订阅只接受 `projects` 中列出的项目。内置 `desktop` 仅在完全未创建配置文件时沿用 Codex 信任表。

路径规则：

- 使用本地绝对路径，拒绝 UNC 网络路径。
- 实际打开前会解析真实路径，并要求仍位于授权目录。
- 不允许把磁盘根目录或用户主目录直接作为项目。
- 文件必须显式列出，服务不会自动遍历目录。
- 每订阅分别配置 `projects`，因此切换订阅不会自动扩大或复用其他订阅的文件授权。

若一个任务没有文件，`projects` 可以保持为空。有文件时，可以把 `defaultProject` 配好并省略工具里的 `project`，也可以在单次调用中显式传 `project`，该路径仍必须位于当前订阅的 `projects` 内。

## API 响应规则

`chat-completions` 发起一次非流式请求：

```json
{
  "model": "<profile.model>",
  "stream": false,
  "max_tokens": 8192,
  "messages": [
    {"role": "system", "content": "..."},
    {"role": "user", "content": "<task and selected materials>"}
  ]
}
```

以下响应会终止任务：

- HTTP 非 2xx、重定向、网络错误、超过六分钟或超过 4 MiB。
- 包含 `error`、工具调用、函数调用或拒绝内容。
- `finish_reason` 不是 `stop`，包括因长度截断的 `length`。
- 消息角色不是 `assistant` 或内容为空。
- 答复正文包含本次 API 密钥原文。

错误信息只保留状态码或固定分类，不回传服务商错误正文。用量只提取整数 `prompt_tokens`、`completion_tokens` 和 `total_tokens`，转换为 `inputTokens`、`outputTokens` 和 `totalTokens`。

## 环境变量与客户端

API 密钥由启动 MCP 进程的客户端环境提供。Codex 安装器会扫描当前配置中的所有 `apiKeyEnv`，写入：

```toml
env_vars = ["DEEPSEEK_API_KEY", "KIMI_API_KEY"]
```

它传递进程环境中的变量，不把值写入 `config.toml`。以后新增环境变量名时，请重新运行 `node setup.mjs install` 更新这份名单。Claude Code、Gemini CLI 和其他客户端的环境继承方式见 [clients.md](clients.md)。

## 常见错误

| 现象 | 检查 |
| --- | --- |
| `订阅不存在` | 订阅名大小写和空格必须完全匹配，先调用 `agent_status`。 |
| `默认订阅未就绪` | Harness 检查桌面端安装与登录文件，API 检查对应环境变量是否非空。 |
| `仅允许此订阅已信任项目的确切根目录` | 检查 `projects`、调用传入的 `project`、真实路径和符号链接。 |
| `文件不是有效 UTF-8` 或疑似凭据 | 文件不会发送。移除二进制内容或脱敏后重试。 |
| `API HTTP 401/403` | 检查 `apiKeyEnv` 指向的环境变量及服务商权限。 |
| `API HTTP 429` | 已按失败停止。检查额度或限流后再由调用方决定是否重新发起。 |
| `修订超出输入上限` | 首次材料接近 768 KiB 时可能没有空间附加历史输出。按调用方接管语义处理，拆分任务后重新发起。 |
