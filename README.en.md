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

<p align="center"><strong>Save main-agent tokens and make tight subscription quotas go further by delegating bounded work to replaceable workers, while the main agent keeps decisions, file edits, tests, and acceptance.</strong></p>

<p align="center">A local stdio MCP hub for named workers, explicit file scope, and a visible nine-stage development workflow.</p>

<p align="center">
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml"><img src="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/actions/workflows/test.yml/badge.svg?branch=main&style=for-the-badge" alt="Tests"></a>
  <a href="https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest"><img src="https://img.shields.io/github/v/release/JACKSKYHADES0910/Agent-Delegate-MCP?style=for-the-badge&logo=github&logoColor=white&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1c7c68?style=for-the-badge" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22 or newer">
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

**Requirements**

- Node.js **22 or newer**.
- A signed-in **DeepSeek Harness Desktop** profile, **or** the environment variable `DEEPSEEK_API_KEY`.
- Run the command inside the project directory you want the worker to read.

```powershell
irm https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/latest/download/install.ps1 | iex
```

<details>
<summary>Narrow-screen version of the same PowerShell command</summary>

```powershell
$u = (
  'https://github.com/' +
  'JACKSKYHADES0910/' +
  'Agent-Delegate-MCP/releases/' +
  'latest/download/install.ps1'
)
irm $u | iex
```

Both forms run the same installer. The primary one-line form remains the shortest command.
</details>

The installer is visible and bounded:

1. Downloads the source ZIP and `SHA256SUMS.txt` for the selected Release.
2. Verifies SHA-256 before extracting into a temporary directory.
3. Detects Harness and API availability and creates `desktop`, `api`, or `multi` configuration.
4. Installs and registers Codex, then performs an offline MCP handshake.
5. Rolls back files created by this run on failure and cleans its temporary directory.

It does not make a paid model call during installation. Existing configuration is not overwritten. Restart Codex, Claude Code, or Gemini after installation.

## Contents

- [Understand it in 30 seconds](#understand-it-in-30-seconds)
- [Delegation and review loop](#delegation-and-review-loop)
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
| **MCP Core** | Routes named subscriptions, enforces project scope, snapshots inputs, and exposes workflow state | Does not edit the project or execute model-suggested commands |
| **Worker** — DeepSeek Harness or a compatible API | Evaluates only the assigned stage and returns bounded text or a candidate diff | Has no file, shell, network, browser, or re-delegation tools |

Read the same idea in three parts: **the main agent owns the outcome**, **MCP Core protects the boundary**, and **the worker performs one visible job**.

## Delegation and review loop

<p align="center">
  <img src="docs/assets/delegation-flow.en.svg" alt="Current workflow: the main agent routes work to a worker and reviews the result; failed checks retry, while the attempt limit or no progress moves the task to main-agent takeover." width="100%">
</p>

This diagram matches the current one-shot tools. `agent_delegate` sends bounded, allowed work to a locked worker. The main agent reviews the result. If a specific check fails and attempts remain, `agent_revise` sends concrete feedback under the same `taskId`, route, and input snapshot. The task allows three total attempts: one initial delegation and at most two revisions. Accepted work is integrated and delivered. When the limit is reached, the answer is unchanged, or the main agent decides there is no progress, the main agent takes over and completes the task.

This is the simple delegation loop. Staged development uses the nine-stage workflow described below, and the service never starts that workflow implicitly.

Color supports the labels without carrying meaning alone: blue marks the main agent, cyan marks worker execution and revision, amber marks routing or a retained-fix path, red marks the limit or no-progress stop, and green marks acceptance and delivery. Solid arrows show normal progression, and the single dashed cyan path is the `agent_revise` loop with at most two retries.

## Why people use it

- **Keep the main agent in control.** Planning, edits, tests, and final choices stay with the agent that owns the project context.
- **Replace any side without a rewrite.** Move between Codex, Claude Code, Gemini, and other MCP clients. Switch Harness or compatible API models by profile.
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
- Workflow state lives in memory, expires after **24 hours**, and resets on restart.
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

Example:

> Use `agent_delegate` on `LICENSE`, ask the worker to identify the license, and show the tool result before accepting it.

For staged development, ask the main agent to begin with `agent_workflow_start` and follow the stage returned by each `agent_workflow_step`.

## Safety boundaries

- Workers have **no tools**, cannot edit files, cannot run commands, and cannot delegate again.
- API keys stay in environment variables. Configuration stores variable names only.
- Each subscription owns a separate project allowlist. Switching profiles never expands another profile's scope.
- Hidden paths, symlinks, junctions, hard links, device names, non-UTF-8 data, common credential patterns, and oversized inputs are refused.
- Chat Completions allows HTTPS or loopback HTTP only and rejects redirects, tool calls, incomplete replies, and oversized responses.
- The service listens on **no network port**. It runs locally over stdio.
- Credential patterns are a safety screen, not a promise to detect every secret or private fact. Confirm that every input is allowed to reach the selected provider.

---

## Technical details

This section covers implementation and configuration. You do not need it to understand or install the project.

| Layer | Current implementation |
| --- | --- |
| **Runtime** | Node.js 22+, ESM, zero runtime dependencies |
| **Protocol** | Local stdio MCP; seven tools; no HTTP listener |
| **Providers** | DeepSeek Harness Desktop adapter and OpenAI-compatible Chat Completions adapter |
| **Routing** | Named profiles, one default profile, explicit per-run selection, no silent fallback |
| **Workflow** | Nine stages, three attempts per worker stage, 24 transitions, 24-hour in-memory runs |
| **Installation** | GitHub Release ZIP, SHA-256 verification, PowerShell 5.1/7 installer, offline MCP handshake |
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

### Minimal profile shape

```json
{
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
- [v2.1.3 requirements and release checklist](docs/releases/v2.1.3.md)
- [2.1 audit and verification](docs/audit-v2.1.md)
- [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

### Current limits

- Profile selection is explicit. Automatic priority or quota fallback is not enabled.
- Workflow runs are process-local and expire after 24 hours.
- A run currently locks one worker profile.
- The Harness adapter targets Windows DeepSeek Harness Desktop.
- Chat Completions uses non-streaming `/chat/completions` and `max_tokens`.
- QA handoff, DTS, streaming output, and persistent queues remain on the roadmap.
- The package is distributed through GitHub Releases and is not published to npm.
- Token and quota savings vary with task size and review effort; the project does not promise a fixed percentage.

## Maintenance rules

- Every README update must change both `README.md` (default Chinese) and `README.en.md` (English). An update to only one language is incomplete.
- Visual, layout, diagram, icon, or page changes must be reviewed against **Figma, Canvas (`canvas-design`), Canva, and Apple Human Interface Guidelines (Apple Design)**. If a tool cannot be used, record the blocker instead of claiming it was used.
- The README parity test checks language switches, equivalent command blocks, required design references, and local assets.

## License

[MIT](LICENSE)
