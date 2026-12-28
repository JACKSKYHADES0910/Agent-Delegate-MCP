<p align="center">
  <strong>English</strong> · <a href="README.md">简体中文</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner.en.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner.en.light.svg">
    <img src="docs/assets/banner.en.light.svg" alt="Agent Delegate MCP: the main agent delegates to an MCP core that routes bounded work to a worker." width="100%">
  </picture>
</p>

<h1 align="center">Agent Delegate MCP</h1>

<p align="center"><strong>Delegate code reviews, test case design and patch drafts from Codex, Claude Code or Gemini CLI to DeepSeek to save main-agent tokens.</strong></p>

<p align="center">This local MCP server supports DeepSeek Harness and OpenAI-compatible Chat Completions APIs. Workers can run in parallel while the main agent edits files, runs tests and reviews results.</p>

<p align="center">
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml"><img src="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml/badge.svg?branch=main&style=for-the-badge" alt="Tests"></a>
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest"><img src="https://img.shields.io/github/v/release/JACKSKYHADES0910/Agent-Delegate-MCP?style=for-the-badge&logo=github&logoColor=white&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1c7c68?style=for-the-badge" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22 or newer">
  <a href="https://www.tensorblock.co/mcp/servers/github-jackskyhades0910-agent-delegate-mcp-826e635b"><img src="https://mcp-index.tensorblock.co/v1/servers/github-jackskyhades0910-agent-delegate-mcp-826e635b/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
</p>

<p align="center">
  <a href="#one-command-install">Install</a> ·
  <a href="#understand-it-in-30-seconds">Understand</a> ·
  <a href="#a-workflow-that-stays-visible">Workflow</a> ·
  <a href="#safety-boundaries">Safety</a> ·
  <a href="#technical-details">Technical details</a> ·
  <a href="docs/clients.md">Clients</a>
</p>

## One-command install

On Windows, install a main agent such as **Codex** and [Node.js 22+](https://nodejs.org/en/download). Set up one worker below, then run this command in PowerShell from your project folder.

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

**First time here? Choose one worker to receive tasks.**

| Connection | Before you install |
| --- | --- |
| [DeepSeek Harness Desktop](https://www.deepseek.com/en/download/) | Sign in and install `dsh` from the Application menu. No separate API key is required. |
| [DeepSeek API](https://api-docs.deepseek.com/) | Save your key in the Windows user environment variable `DEEPSEEK_API_KEY` and reopen PowerShell. You can skip Harness. |

**Only the main agent needs to stay open.** The server starts `dsh` on demand, so you can close Harness. [APIs such as Kimi](docs/configuration.md#多订阅与能力目录示例) require manual setup. Kimi Code can stay closed.

Restart Codex and try this in a new chat. The offline check makes no model calls. Delegation may incur charges.

> Check readiness offline with `agent_status`. If ready, use `agent_delegate` to get boundary tests for an integer field that accepts 1 through 100. Send no files. Review the results.

The installer registers only Codex automatically. For Claude Code or Gemini CLI, follow the [client guide](docs/clients.md).

**Clients that support MCPB** can import the [v2.3.0 bundle](https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/download/v2.3.0/agent-delegate-mcp-2.3.0.mcpb). Check the version and SHA-256 in the [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.JACKSKYHADES0910%2Fagent-delegate-mcp/versions/latest) or browse the [Glama listing](https://glama.ai/mcp/servers/JACKSKYHADES0910/Agent-Delegate-MCP). The bundle uses Node.js 22+ and reads your local worker settings. On first use, follow the [configuration guide](docs/configuration.md) to set up a profile and authorize projects. Keep keys out of the bundle.

<details>
<summary>Narrow-screen command and installation steps</summary>

```powershell
$u = (
  'https://github.com/' +
  'JACKSKYHADES0910/' +
  'Agent-Delegate-MCP/releases/' +
  'latest/download/install.ps1'
)
irm $u | iex
```

Both commands run the same installer. It preserves existing profiles and makes no paid model calls.

1. Downloads the source ZIP and `SHA256SUMS.txt` for the selected Release.
2. Verifies SHA-256 before extracting into a temporary directory.
3. Detects Harness and API availability and creates `desktop`, `api`, or `multi` configuration.
4. Registers the MCP server with Codex and performs an offline handshake.
5. Rolls back files created by this run on failure and cleans its temporary directory.

</details>

## Contents

- [Understand it in 30 seconds](#understand-it-in-30-seconds)
- [Delegation and review loop](#delegation-and-review-loop)
- [Async collaboration and doorbell](#async-collaboration-and-doorbell)
- [Worker capabilities and Work Buffer](#worker-capabilities-and-work-buffer)
- [Why people use it](#why-people-use-it)
- [A workflow that stays visible](#a-workflow-that-stays-visible)
- [Timeline data flow](#timeline-data-flow)
- [Start in one minute](#start-in-one-minute)
- [Safety boundaries](#safety-boundaries)
- [Technical details](#technical-details)

## Understand it in 30 seconds

| Role | What it does | What it never does |
| --- | --- | --- |
| **Main Agent** — Codex, Claude Code, Gemini, or another MCP client | Plans the work, reads results, reviews code, edits files, runs tests, and accepts delivery | Does not hand over uncontrolled repository access |
| **MCP Core** | Routes profiles, enforces project/input limits, schedules async jobs, and maintains the doorbell, capability grants, Work Buffer, and workflow state | Does not edit project source code or execute model-suggested commands |
| **Worker** — DeepSeek Harness or a compatible API | Handles only its assignment and returns bounded text, a candidate diff, or a structured request | Has no default file, shell, network, browser, skill, MCP, plugin, or re-delegation tools |

Read the same idea in three parts: **the main agent owns the outcome**, **MCP Core protects the boundary**, and **the worker performs one visible job**.

## Delegation and review loop

<p align="center">
  <img src="docs/assets/delegation-flow.en.svg" alt="Current workflow: the main agent routes work to a worker and reviews the result; failed checks retry, while the attempt limit or no progress moves the task to main-agent takeover." width="100%">
</p>

This diagram matches the current one-shot tools. `agent_delegate` sends bounded, allowed work to a locked worker. The main agent reviews the result. If a specific check fails and attempts remain, `agent_revise` sends concrete feedback under the same `taskId`, route, and input snapshot. The task allows three total attempts: one initial delegation and at most two revisions. Accepted work is integrated and delivered. When the limit is reached, the answer is unchanged, or the main agent decides there is no progress, the main agent takes over and completes the task.

This is the simple delegation loop. Staged development uses the nine-stage workflow described below, and the service never starts that workflow implicitly.

Color supports the labels without carrying meaning alone: blue marks the main agent, cyan marks worker execution and revision, amber marks routing or a retained-fix path, red marks the limit or no-progress stop, and green marks acceptance and delivery. Solid arrows show normal progression, and the single dashed cyan path is the `agent_revise` loop with at most two retries.

## Async collaboration and doorbell

<p align="center">
  <img src="docs/assets/async-doorbell.en.svg" alt="Async collaboration and doorbell: the main agent dispatches one to N workers, the doorbell collects questions, capability requests, results and failures, the main agent decides when to handle each event, and both sides use the Work Buffer." width="100%">
</p>

`agent_job_start` accepts 1 to 8 assignments and immediately returns `sessionId` plus each `jobId`. One assignment is 1-to-1; multiple assignments form 1-to-N. Each assignment locks its profile, model, input snapshot and capability grants. Per-session `maxConcurrency` and a global concurrency cap bound simultaneous Worker calls.

By default the server sends metadata-only `info` notices for new events, recovered sessions, restored logging and expired leases awaiting a new claim. The host decides whether a notice wakes the main agent. Call `agent_job_wait` at checkpoints even if no notice arrived. Use `timeoutMs: 0` for an immediate poll. Return the current `eventId` and `leaseId` with `agent_job_reply`. Reclaim the event after expiry. A stale lease cannot commit a decision.

Background work does not block the main agent. Questions, capability requests, results and failures become doorbell events. `agent_job_wait` long-polls with leased events and scores them using the main agent's `focus.interruptible`, `switchCost` and `costByKind`. It returns a generic score, reason codes and a `handleNow`, `handleAfterCheckpoint` or `queue` recommendation. The service only advises; the main agent decides whether to pause its current task. `eventId` resolution is idempotent, so duplicate or conflicting replies cannot wake a Worker twice.

**Take over after a restart (v2.3.0 and later)**

1. Call `agent_work_buffer` with `action: "discover"` and the original trusted absolute `project`. Specify an original `profile` if the default did not participate.
2. Select a returned `sessionId` and call `action: "recover"` with the same project and profile. Use `list` for the plan and evidence index, then `read` to inspect entries. The `workflow` field includes the stage, attempt counts and evidence references.
3. Check `agent_job_status` and claim events. Recovered events allow `takeover` or `ack` for an existing result. Verify in-flight work first because it may already have been billed. Recovery never resends requests, restores grants or resumes a workflow. After review, the main agent calls `agent_work_finalize` to archive the session.

## Worker capabilities and Work Buffer

**Capability permissions**

Workers have no default Skill, MCP, plugin or tool permission. The main agent can inspect its own plugins and rules, read service configuration through `agent_capability_catalog`, reference configured descriptors with `capabilityIds`, or pass inert descriptors selected by the main agent through `grants` at dispatch. When a Worker needs another capability, it can only return a strict nonce-bound control block. MCP Core turns that into a `capability_request` doorbell event and never executes external tools. The main agent approves, denies, grants only, takes over, or executes in its own environment and returns sanitized data through `agent_job_reply`. Even pre-authorized capabilities still require this main-agent mediation for each request. Granting access alone does not spend a call. Returning a sanitized result consumes one authorized use.

**Work Buffer and plan**

Async sessions and workflows with a trusted project lazily create `<project>/.agent-delegate/`. The directory is self-ignored without modifying the project's root `.gitignore`. During a task, goals, brief/reverse-brief, design, coding/review, feedback and verification artifacts stay under `.agent-delegate/buffer/<sessionId>/`. The main agent uses `agent_work_buffer`; Workers receive no filesystem access and only get a bounded MCP context pack for their assignment. `shared` entries are reusable, `assignment` entries stay with that Worker, and `main` entries stay private to the main agent.

After aligning on requirements, the main agent maintains the plan through acceptance. Pass `plan` to `agent_job_start` to include it in the first Worker call. Use the returned `sessionId` with `agent_plan_update` for changes. All Workers in the session can see the plan. Statuses are fixed to ✅ completed, ⏳ pending, 🔄 in_progress, 👀 review, ⚠️ blocked, ❌ failed and ⏭️ skipped. A buffered nine-stage workflow must have a non-empty plan before entering Coding. For workflows, update the plan using `buffer.sessionId`. Passing integration finalizes the workflow automatically. For async jobs, review the pending results and call `agent_work_finalize`. Both paths write one concise report containing the plan before deleting iterative cache files. If the report cannot be written, the Buffer remains intact.

## Why people use it

- **Keep the main agent in control.** Planning, edits, tests, and final choices stay with the agent that owns the project context.
- **Replace any side without a rewrite.** Move between Codex, Claude Code, Gemini, and other MCP clients. Switch Harness or compatible API models by profile.
- **Keep memory across async work.** 1-to-N background jobs, leased doorbell events and a project Work Buffer preserve plans, evidence and artifacts even when the main context is compressed.
- **Make capability access safe by default.** Workers can only request capabilities; the main agent decides and executes. Default grants are empty, and no hidden plugin or skill path exists.
- **Avoid hidden task drift.** The workflow exposes stage, owner, allowed verdicts, attempts, return paths, artifact digests, and review gates.
- **Send less and know why.** Only explicitly selected UTF-8 files enter a run, bounded by each profile's project allowance and a 768 KiB input limit.

## A workflow that stays visible

The optional development workflow groups nine stages into five reviewable gates:

| Gate | Who is involved | Required outcome |
| --- | --- | --- |
| **Brief & align** | Main agent + worker | Requirement brief → reverse brief → aligned acceptance criteria |
| **Design & review** | Main agent + worker | A short design document, reviewed before coding begins |
| **Code & review** | Main agent + worker | A candidate unified diff, independently reviewed before it is applied |
| **Verify** | Main agent | Actual commands, test results, evidence, and remaining risks |
| **Integrate** | Main agent | Cross-module and regression confirmation |

Rules that keep the workflow understandable:

- Failed reviews return only to declared upstream stages.
- Each worker stage may run at most **3 times**; a failure consumes an attempt and rework does not reset it.
- Each run allows at most **24 transitions**.
- Worker stages reject client-side verdicts and artifacts.
- The route, model, task, and file snapshot are locked when a run starts.
- A workflow in a trusted project lazily opens a Work Buffer and mirrors stage artifacts into it. Before leaving design review for Coding, `agent_plan_update` must create a non-empty plan.
- Completion, cancellation and expiry write a concise report with the plan before clearing the cache. Runs expire after **24 hours**. Only buffered workflows save stage details for takeover.
- Scope large patches to independently verifiable changes. Harness requests up to 8,192 tokens for reports and 32,768 for drafts and patches. An explicit `OUTPUT_LIMIT` discards partial output. `TIMEOUT` indicates a timeout. `INCOMPLETE` means the run did not confirm completion and the cause remains unknown.
- QA handoff and DTS are intentionally outside this version.

The complete state table, data structures, context diagram, sequence diagram, and data-flow diagram are in the [low-level design](docs/lld.md).

## Timeline data flow

<p align="center">
  <img src="docs/assets/dataflow-timeline.en.svg" alt="Dashed timeline data flow from request and MCP guard, through worker execution and main-agent review, to delivery, feedback retry, or takeover." width="100%">
</p>

The dashed top rail shows time advancing, solid arrows show data handoff between stages, and the dashed cyan return path shows retry. A retry returns to the worker with concrete feedback while preserving the same `taskId`, route, and input snapshot. The same flow is available as searchable Mermaid text in the [low-level design](docs/lld.md).

## Start in one minute

1. Run the installer from your project directory.
2. Restart your MCP client and start a new session.
3. Ask your main agent to delegate one bounded task and verify the result.

One-shot example:

> Use `agent_delegate` on `LICENSE`, ask the worker to identify the license, and show the tool result before accepting it.

Async 1-to-N example: ask the main agent to dispatch one to N assignments with `agent_job_start`, create a plan with `agent_plan_update`, and handle doorbell events with `agent_job_wait`. When a Worker asks for a capability, the main agent decides and executes it. Finish with `agent_work_finalize` to write one concise report and remove iterative cache files.

For staged development, begin with `agent_workflow_start` and advance through `agent_workflow_step`. Call `agent_plan_update` before passing document review; completion writes the report and cleans the Work Buffer.

## Safety boundaries

- Workers have **no tools**, cannot edit files, cannot run commands, and cannot delegate again.
- Workers have no default Skill, MCP or plugin permission. Capability descriptors come only from the main agent's explicit configuration or grant, and execution always stays with the main agent.
- API keys stay in environment variables. Configuration stores variable names only.
- Each subscription owns a separate project allowlist. Switching profiles never expands another profile's scope.
- Hidden paths, symlinks, junctions, hard links, device names, non-UTF-8 data, common credential patterns, and oversized inputs are refused.
- Chat Completions allows HTTPS or loopback HTTP only and rejects redirects, tool calls, incomplete replies, and oversized responses.
- The service listens on **no network port**. It runs locally over stdio.
- `.agent-delegate/` is self-ignored, uses canonical path checks, refuses symlinks and junctions, enforces quotas, and cleans iterative files on finish. It is never committed automatically.
- Credential patterns are a safety screen, not a promise to detect every secret or private fact. Confirm that every input is allowed to reach the selected provider.

---

## Technical details

This section covers implementation and configuration. You do not need it to understand or install the project.

| Layer | Current implementation |
| --- | --- |
| **Runtime** | Node.js 22+, ESM, zero runtime dependencies |
| **Protocol** | Local stdio MCP; sixteen tools; no HTTP listener |
| **Providers** | DeepSeek Harness Desktop adapter and OpenAI-compatible Chat Completions adapter |
| **Routing** | Named profiles, one default profile, explicit per-run selection, no silent fallback |
| **Async scheduling** | 1-to-1 and 1-to-N sessions, background jobs, per-session and global concurrency caps, leased doorbell scoring |
| **Capabilities** | Empty default grants, configured descriptors, Worker control requests, main-agent mediation and idempotent replies |
| **Working memory** | `.agent-delegate/` Work Buffer, assignment-filtered context packs, plan, final report and cleanup |
| **Workflow** | Nine stages, three attempts per worker stage, 24 transitions, 24-hour in-memory runs |
| **Install and gates** | GitHub Release ZIP, SHA-256 verification, PowerShell 5.1/7 installer, offline handshake, Linux/Windows CI and Markdown privacy scan |
| **Distribution** | MIT license, public GitHub repository, GitHub Actions on Linux/Windows and Node.js 22/24 |

### MCP tools

| Tool | Purpose |
| --- | --- |
| `agent_status` | Check profiles and readiness; `live=true` runs one small billable arithmetic check. |
| `agent_delegate` | One-shot delegation with `report`, `draft`, or `patch` output. |
| `agent_revise` | Revise the same task with a fixed subscription and input snapshot. |
| `agent_workflow_start` | Start the nine-stage development workflow and lock route + inputs. |
| `agent_workflow_step` | Submit a main-agent verdict or execute the current worker stage. |
| `agent_workflow_status` | Inspect stages, attempts, artifacts, and transitions. |
| `agent_workflow_cancel` | Cancel an idle run; in-flight work uses MCP cancellation notifications. |
| `agent_job_start` | Start an async session with 1 to 8 assignments, locking every route, snapshot and grant. |
| `agent_job_status` | Inspect session, job, doorbell, plan and Work Buffer summaries. |
| `agent_job_wait` | Long-poll and lease doorbell events, returning generic scoring and recommendations for the current focus. |
| `agent_job_reply` | Idempotently answer questions, approve/deny capabilities, accept/revise results, retry failures or take over. |
| `agent_job_cancel` | Cancel one assignment or a whole session and close pending doorbell events. |
| `agent_capability_catalog` | Return only the Skill/MCP/plugin descriptors explicitly declared in configuration. |
| `agent_work_buffer` | List, read or append entries, discover and take over unfinished sessions in a trusted project. |
| `agent_plan_update` | Create or replace the plan table with ✅/⏳/🔄/👀/⚠️/❌/⏭️ statuses. |
| `agent_work_finalize` | Write one concise report containing the plan, then remove iterative cache files. |

### Minimal profile shape

```json
{
  "capabilities": [
    {
      "id": "figma.inspect",
      "kind": "mcp",
      "label": "Figma inspection",
      "description": "Read selected node bounds and styles",
      "maxCalls": 2
    }
  ],
  "defaultProfile": "desktop",
  "profiles": {
    "desktop": {
      "type": "harness",
      "model": "deepseek-flash",
      "dshCmd": "C:/Applications/DeepSeekHarness/dsh.cmd",
      "projects": ["D:/Project/Example"],
      "defaultProject": "D:/Project/Example"
    },
    "api": {
      "type": "chat-completions",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "model": "deepseek-flash",
      "projects": ["D:/Project/Example"]
    }
  }
}
```

Full fields, presets, and error handling: [Configuration](docs/configuration.md).<br>
Client registration for Codex, Claude Code, Gemini CLI, and generic stdio clients: [Clients](docs/clients.md).

### Project documentation

- [Low-level design and diagrams](docs/lld.md)
- [Architecture and extension contract](docs/architecture.md)
- [Configuration and installation](docs/configuration.md)
- [Client setup](docs/clients.md)
- [Roadmap and compatibility](docs/roadmap.md)
- [Design guidelines](docs/design-guidelines.md)
- [v2.2.0 requirements and release checklist](docs/releases/v2.2.0.md)
- [v2.3.0 requirements and release checklist](docs/releases/v2.3.0.md)
- [Restart, doorbell and long-task verification (in Chinese)](docs/audit-recovery.md)
- [2.1 audit and verification](docs/audit-v2.1.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

### Current limits

- Profile selection is explicit. Automatic priority or quota fallback is not enabled.
- Takeover requires an unexpired local record written by this build, the original OS user and project, and continued authorization for every original profile and model. Older caches are left for manual review. Unbuffered workflows and synchronous revisions remain process-local.
- A workflow run still locks one worker profile. A 1-to-N async session may lock a different profile and model for each assignment.
- Workers never execute Skills, MCP or plugins directly. Every capability is mediated by the main agent.
- The Harness adapter targets Windows DeepSeek Harness Desktop.
- Chat Completions uses non-streaming `/chat/completions` and `max_tokens`.
- QA handoff, DTS, streaming output, and persistent queues remain on the roadmap.
- The package is distributed through GitHub Releases and is not published to npm.
- Token and quota savings vary with task size and review effort; the project does not promise a fixed percentage.

## Maintenance rules

- Every README update must change both `README.md` (default Chinese) and `README.en.md` (English). An update to only one language is incomplete.
- Visual, layout, diagram, icon, or page changes must be reviewed against **Figma, Canvas (`canvas-design`), Canva, and Apple Human Interface Guidelines (Apple Design)**. If a tool cannot be used, record the blocker instead of claiming it was used.
- The README parity test checks language switches, equivalent command blocks, required design references, and local assets.
- Run `node scripts/check-privacy.mjs` before every commit. It scans all Markdown for personal absolute paths, email addresses, phone numbers, service tokens or credential assignments. Local work notes and `.agent-delegate/` are excluded from Git.

## License

[MIT](LICENSE)
