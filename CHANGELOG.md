# Changelog

## 2.3.0 — 2026-12-28

- Added explicit project-scoped takeover for interrupted jobs and buffered workflows. Recovery preserves evidence and outstanding decisions without resuming paid calls or grants.
- Added lease IDs, metadata reminders and persisted decision receipts. Cleanup retries require a matching terminal record and report.
- Roll back startup if the goal or first checkpoint fails. Release undelivered event leases on storage failure and keep terminal report retries available.
- Added a bilingual first-run guide with a no-file boundary-test example.
- Distinguished model output limits, truncation, response size, timeout and incomplete Harness runs. Explicit limits prevent repeating the same oversized request.

## 2.2.0 — 2026-12-28

### Added

- Async Session/Job framework with 1-to-1 and 1-to-N assignments, per-session and global concurrency limits, locked routes/snapshots, cancellation, retries, feedback and final takeover.
- Doorbell event queue with long polling, lease reclaim, idempotent resolution, conflict detection, optional MCP logging notification and generic scoring from blocking, age, deadline, reply-cost mapping and main-agent focus.
- Main-agent mediated capability permissions: configured Skill/MCP/plugin descriptors, empty default grants, nonce-bound Worker control protocol, explicit approval/denial, per-assignment call limits and audit summaries.
- Project-local Work Buffer with atomic JSON/Markdown storage, self-ignore, pinned/shared/assignment/main visibility, bounded context packs, TTL/capacity limits, plan revisions, concise final reports and cleanup markers.
- Plan table tool with deterministic ✅/⏳/🔄/👀/⚠️/❌/⏭️ icons. Buffered development workflows require a plan before Coding and finalize their buffer on completion, cancellation or expiry.
- Nine new MCP tools: `agent_job_start`, `agent_job_status`, `agent_job_wait`, `agent_job_reply`, `agent_job_cancel`, `agent_capability_catalog`, `agent_work_buffer`, `agent_plan_update`, `agent_work_finalize`.
- Bilingual async collaboration and doorbell diagrams, a Markdown privacy scanner, CI privacy gate and expanded tests for jobs, buffer, doorbell, capabilities, privacy and workflow integration.

### Changed

- Moved tool definitions out of `server.mjs`; removed the global single-execution slot so control calls can run while background Workers execute.
- Extended profile configuration with optional top-level `capabilities` descriptors and added project authorization for shared Work Buffers.
- Updated installer runtime file ownership, managed collaboration rules, configuration format, architecture, LLD, roadmap and bilingual README structure.
- Kept the existing 7 tools and their v2.1 semantics compatible with the 16-tool v2.2 surface.

### Fixed

- Cancellation now aborts in-flight background jobs, closes pending doorbell events and migrates buffered workflows to a concise final record.
- A failed batch preflight cannot dispatch earlier assignments. Cancellation releases scoped waits, and unchanged revisions or exhausted rounds prevent further model calls.
- Pure grants preserve the call allowance. Doorbell notifications respect `logging/setLevel`. A shared plan may be supplied before the first Worker call.
- Buffered drafts follow the session lifetime. Report failures preserve iterative data and can be retried. Cleanup checks project and session ownership.
- Upgrade and uninstall use the file list for the installed marker. Release packages exclude ignored workspace files.
- Reports redact both the supplied project path and its canonical spelling. Privacy checks fail CI when Markdown contains personal paths, email addresses, phone numbers or credential patterns.

### Deferred or blocked

- Active Jobs, doorbells and workflows remain process-local and do not auto-resume after MCP restart.
- Worker capability execution remains mediated by the main agent; no direct Harness Skill/MCP tool exposure.
- Workflow stage-to-profile mapping, streaming progress, persistent queues and automatic quota fallback remain future work.
- The previous design pass recorded Figma and Canva access limits. This revision uses local SVG sources and a rendered layout review. No remote design edits were made.

### Verification

- 106 local tests passed, including end-to-end MCP checks. Two concurrent live Harness jobs completed and notified the main agent. The offline handshake listed 16 tools.
- Both PowerShell versions passed isolated upgrade, rule refresh and uninstall checks. The ZIP was tested again after extraction. See [release verification](docs/releases/v2.2.0.md) for the CI and published package results.

## 2.1.4 — 2026-12-27

### Fixed

- Fixed invisible connector shafts in all four SVG diagrams. The previous paths used `slate` or `amber` as CSS color values, which browsers rejected, leaving only arrowheads visible. Every semantic connector now maps to an explicit palette hex color.
- Increased connector strokes to 3.2 pixels and primary loops to 3.5 pixels, with smaller 9-pixel markers so short links keep visible shafts and clear arrowheads.
- Replaced the large timeline legend panel with a slim 52-pixel full-width bar at the bottom and increased the timeline canvas to 1600×920.
- Updated Chinese and English SVGs together and expanded automated checks to reject named semantic stroke values and verify the compact legend placement.

### Verification

- 49 local tests passed, including explicit SVG stroke-color and bottom-legend checks.
- All four final SVGs rendered at 1600×1360 or 1600×920 and were visually inspected. Every connector shaft is visible.
- `node setup.mjs check` passed offline, `npm pack --dry-run` included 45 entries, and Windows PowerShell 5.1/7 parsing reported zero errors.
- Formal Codex and profile configuration hashes remained unchanged.
- GitHub Actions passed on Ubuntu/Windows and Node.js 22/24; the Release ZIP reran all 49 tests.
- The published one-line installer upgraded the formal runtime to v2.1.4 without changing the profile, Codex config, or managed rules, and passed the offline seven-tool handshake.

## 2.1.3 — 2026-12-27

### Changed

- Rebuilt the Simplified Chinese and English workflow diagrams at 1600×1360 with full-width layouts, uniform size families, consistent type scale, and a concise title-only header.
- Applied semantic colors across the workflow: blue for main-agent work, cyan for Worker/retry, amber for routing and retained-fix decisions, red for the attempt limit or no progress, and green for acceptance/delivery.
- Rebuilt the Chinese and English timeline data-flow diagrams at 1600×880 with five equal cards, one consistent typography scale, a compact legend, and less empty space.
- Updated README image widths, alt text, and bilingual prose so the flow, color, dashed-rail, solid-handoff, and retry semantics are readable without relying on color alone.

### Fixed

- Removed the workflow subtitle and footer copy so the image reads as one workflow diagram.
- Made the `agent_revise` step a full-size card and reduced its loop to one dashed return path, eliminating the overlapping solid/dashed line bug.
- Added a clear next step from the red stop branch to main-agent takeover and then delivery.
- Removed timeline arrow collisions by separating the time rail, forward data arrows, and retry loop into non-overlapping paths.

### Deferred or blocked

- New Figma edits remain blocked by the Figma Starter MCP call limit; the v2.1.1 Figma page source is retained.
- Canva still requires reauthentication, so no Canva artifact is claimed.
- Apple Human Interface Guidelines and the local `canvas-design` containment review were applied directly.

### Verification

- 49 local tests passed, including the expanded README/SVG semantics checks.
- All four final SVGs rendered deterministically at 1600×1360 or 1600×880 and were inspected for clipping, overlap, type hierarchy, and arrow crossings.
- `node setup.mjs check` completed the offline seven-tool MCP handshake.
- `npm pack --dry-run` included 44 entries, both READMEs, the release record, and all four final diagrams.
- `install.ps1` parsed with zero errors in Windows PowerShell 5.1 and PowerShell 7.7.
- Formal Codex `config.toml`, `AGENTS.md`, and profile configuration hashes remained unchanged.
- GitHub Actions passed on Ubuntu/Windows and Node.js 22/24; the Release ZIP reran all 49 tests successfully.
- The published one-line installer passed an isolated Windows PowerShell 5.1 install, then upgraded the formal runtime from v2.1.2 to v2.1.3 without changing the existing profile, Codex config, or managed rules.
- Formal runtime offline handshake and seven-tool discovery passed on v2.1.3.

## 2.1.2 — 2026-12-27

### Added

- Default Simplified Chinese GitHub README at `README.md`, with a matching standalone English page at `README.en.md` and reciprocal language switches.
- Locale-specific delegation/review diagrams that match the current one-shot `agent_delegate` / `agent_revise` flow, including three total attempts (one initial delegation and up to two revisions), concrete-feedback retry, main-agent takeover, and the explicit `agent_workflow_start` boundary.
- Chinese and English timeline data-flow diagrams whose dashed lines show chronological data and control handoffs, including same-`taskId` retry and no silent subscription fallback.
- README parity automation that checks language switches, heading structure, executable code blocks, anchors, local assets, diagram accessibility, release metadata, and required design references.
- A compact contents list below the primary installation command and explicit README maintenance rules for bilingual and visual-design review.

### Changed

- Reworked the main README and repository About message around the core purpose: saving main-agent tokens and making limited subscription quotas go further.
- Replaced the package allowlist entry for `README.zh-CN.md` with explicit `README.md` and `README.en.md` entries.
- Updated the design guide, roadmap, and release index for the Chinese-default documentation model and the reviewed diagrams.

### Deferred or blocked

- Figma Starter MCP quota was already exhausted when the v2.1.2 diagrams were prepared; the existing Figma desktop/mobile source was retained and no new Figma edit is claimed.
- Canva returned `This app connection requires reauthentication`; no Canva asset is claimed or embedded.
- Local Apple HIG and Canvas composition checks plus direct SVG rendering were used for the delivered diagrams.

### Verification

- 49 local tests passed, including seven README parity/release checks.
- `node setup.mjs check` completed the offline seven-tool MCP handshake.
- `npm pack --dry-run` included both READMEs and the new release record.
- `install.ps1` parsed with zero errors in Windows PowerShell 5.1 and PowerShell 7.7.
- Formal Codex `config.toml` and `AGENTS.md` SHA-256 values remained unchanged after isolated tests.
- All four final diagrams were rendered and inspected at 1200×1280 and 1500×820.
- GitHub Actions passed on Ubuntu/Windows and Node.js 22/24.
- Release ZIP, TGZ, installer, and checksums were built and verified; the ZIP reran all 49 tests.
- The published one-line installer passed an isolated Windows PowerShell 5.1 install and upgraded the formal runtime to 2.1.2 without changing the existing profile, Codex config, or managed rules.
- Formal runtime verification passed: offline handshake, real Harness arithmetic self-check, and a real `LICENSE` file delegation.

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
