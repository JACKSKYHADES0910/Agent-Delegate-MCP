# Security

请不要在公开 Issue、Discussion 或 Pull Request 中提交 API 密钥、登录凭据、公司源码、私有项目内容或可识别个人信息。需要报告漏洞时，请使用本仓库的 Security Advisories 私有报告入口。

报告时可以描述受影响版本、触发条件、预期结果和最小化的复现材料。请先用合成字符串替换密钥和私有内容。

只从本仓库公开的 GitHub Release 获取安装包和 `install.ps1`。脚本在运行前会比较 ZIP 的 SHA-256，但仍建议下载后先阅读脚本与校验文件。Agent Delegate MCP 的配置只允许环境变量名，安装器测试使用隔离的 `CODEX_HOME` 与 `AGENT_DELEGATE_CONFIG`。

文件范围、路径、大小和常见凭据格式检查无法覆盖所有敏感数据。工作流产物保存在当前 MCP 进程内存中，长结果会写入系统临时目录；调用方应在采用或放弃后删除临时材料，并确认内容有权发送给目标服务商。

当前支持版本为 2.x。修复发布后会在 `CHANGELOG.md` 说明影响范围和升级方式。
