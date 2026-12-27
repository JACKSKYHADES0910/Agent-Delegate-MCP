# Changelog

## 2.0.0 — 2026-12-27

### Changed

- Renamed the public package, MCP registration and tools to Agent Delegate MCP.
- Split model services behind `harness` and `chat-completions` adapters.
- Added named subscriptions, a default profile and per-profile project scopes.
- Added API profiles selected by model, HTTPS base URL and key environment variable.
- Kept manual routing with stop-on-error behavior and added roadmap boundaries for optional routing strategies.
- Added offline `init api` and `init multi` configuration presets.
- Changed install verification to offline by default. Live arithmetic checks now require an explicit command or option.
- Changed automatic Codex delegation rules to an explicit `--auto-delegate` opt-in.
- Migrated v1 runtime files, managed configuration and managed rules with rollback support.
- Expanded input and response checks, timeout/cancellation handling and tests.
- Replaced stale documentation with architecture, configuration, client, audit and roadmap guides.

### Compatibility

- 2.x advertises `agent_delegate`, `agent_status` and `agent_revise`.
- Existing sessions can still call cached `dsh_*` names inside a current 2.x server process during migration.
- v1 `codex_to_dsh` configuration and `codex-to-dsh` installation directories are migrated automatically.
- The original `CodexToDS.zip` is retained only as a local ignored backup and is not part of the repository or release.

## 1.1.0

- Added three-attempt review limits and task-scoped revisions.
- Added trusted Codex project checks, explicit UTF-8 file selection and credential screening.
- Added isolated read-only DeepSeek Harness execution and offline installation handshake.
- Added idempotent install, rollback and uninstall protections.
