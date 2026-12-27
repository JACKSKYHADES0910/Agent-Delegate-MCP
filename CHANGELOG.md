# Changelog

## 2.1.1 — 2026-12-27

### Added

- English and Simplified Chinese READMEs with top-level language switching and matching structure.
- Locale-specific light and dark SVG banners selected by GitHub `prefers-color-scheme`.
- Apple Human Interface Guidelines based design guide and global Codex `apple-design` skill.
- Editable Figma desktop and mobile page designs with local variables, shared text styles, reusable components, and rendered preview.
- Per-release requirements checklists under `docs/releases/`; the release builder now requires the matching checklist.

### Changed

- Reordered the README around purpose, requirements, one-command installation, roles, workflow, safety, and then technical details.
- Added a valid short-line PowerShell form for narrow terminals while keeping one-line installation primary.
- Reworked repository About text as a bilingual summary and updated maintenance records.
- Expanded install, client, configuration, and design documentation for the new presentation.

### Fixed

- Fixed the SVG status-pill overflow that clipped `LOCAL · STDIO · MIT` at the right edge.
- Verified light/dark banner contrast from 5.15:1 to 16.52:1 and checked all four variants visually.
- Verified the published one-line installer on the maintainer machine, including a real Harness arithmetic call and a real file delegation.

### Verification

- 42 local tests.
- Linux/Windows and Node.js 22/24 CI matrix.
- Windows PowerShell 5.1 and PowerShell 7 isolated installation.
- Bad SHA-256 zero-write rejection.
- Official installed runtime: offline handshake, live self-check, and `LICENSE` file delegation.

## 2.1.0 — 2026-12-27

### Added

- Optional development workflow with nine stages, declared return paths, per-stage worker limits, transition cap, locked route/snapshot and bounded artifacts.
- Four workflow tools: `agent_workflow_start`, `agent_workflow_step`, `agent_workflow_status` and `agent_workflow_cancel`.
- Low-level design guide with interface, business flow, data structures, context diagram, sequence diagram and data-flow diagram.
- Unified `install.ps1` entry that verifies SHA-256, downloads a release archive and invokes `setup.mjs install --mode auto`.
- Automatic setup probing for Harness and API profiles, zero-write failure when neither is available, and rollback of newly provisioned config.
- Profile-level `dshCmd` for Harness; positional shim arguments remain only for v2 upgrade compatibility.
- Reproducible release builder for ZIP, npm tarball, installer script and checksums.
- GitHub banner, badges, product narrative and workflow overview.
- Isolated install tests that verify official Codex configuration files remain unchanged.

### Changed

- Updated architecture, configuration, client, roadmap, security and audit documentation for 2.1.
- Workflow artifacts are limited to 256 KiB each and 1 MiB per run; current prompts still respect the 768 KiB input limit.
- Installer tests and MCP handshake now verify all seven tools.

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
