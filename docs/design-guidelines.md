# Design guidelines

This repository uses Apple Human Interface Guidelines as its default visual-design baseline. For Apple-platform interfaces, follow the platform guidance directly. For web, GitHub, SVG, diagrams, and documentation, apply the same principles without copying Apple trademarks, icons, product surfaces, or proprietary assets.

## Sources

Primary sources, checked 2026-12-27:

- [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/)
- [Design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles)
- [Layout](https://developer.apple.com/design/human-interface-guidelines/layout)
- [Typography](https://developer.apple.com/design/human-interface-guidelines/typography)
- [Color](https://developer.apple.com/design/human-interface-guidelines/color)
- [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)
- [Motion](https://developer.apple.com/design/human-interface-guidelines/motion)

The [GitHub apple-design topic](https://github.com/topics/apple-design) was used only to discover terminology and community patterns. It is not an Apple specification, and third-party assets were not copied.

## Apple HIG principles applied here

| Principle | Repository rule |
| --- | --- |
| **Purpose** | The first screen states what the tool is, who uses it, and the one action to take. |
| **Agency** | Main-agent control, direct commands, and visible workflow gates remain explicit. |
| **Responsibility** | Permissions, data destination, limits, rollback, and safety boundaries are visible before use. |
| **Familiarity** | Similar actions use the same labels, colors, spacing, and command structure. |
| **Flexibility** | `README.md` is the default Simplified Chinese page, `README.en.md` is the matching English page, and banners provide light and dark themes. |
| **Simplicity** | Product meaning comes before implementation detail. Large configuration tables stay in linked docs. |
| **Craft** | Rendered assets are inspected at desktop and phone widths. Clipping, wrapping, alignment, and contrast are fixed before delivery. |
| **Delight** | Color and illustration support understanding. They do not carry essential information by themselves. |

## GitHub presentation pattern

The page was compared with GitHub Trending's top ten repositories on 2026-12-27. The recurring useful patterns were:

- Put a visual identity, one-sentence description, and primary action near the top.
- Keep a language switch close to the heading when the project serves multiple languages.
- Use badges for a small number of meaningful signals.
- Show installation or the first run before deep architecture and configuration tables.
- Keep large explanations in linked documents.
- Use centered hero treatment selectively, then return to left-aligned prose for scanning.

The README follows this order:

1. Language switch
2. Light/dark locale-specific banner
3. One-sentence product promise
4. Status badges and compact navigation
5. Requirements and one-command installation
6. Compact table of contents after installation
7. Three-role explanation
8. Delegation/review loop and its current-version limits
9. Visible nine-stage workflow and dashed timeline data flow
10. First run and safety boundaries
11. Separator
12. Technical stack, tool list, profile shape, and deep links

## Layout and typography

- Use one primary title, one primary command, and a clear top-to-bottom reading order.
- Align related content; use spacing or containers to express grouping.
- Keep essential prose around comfortable reading width. Avoid long unbounded lines.
- Use a restrained type scale. For web and Markdown, start from system font stacks with an SF Pro fallback where available.
- Use monospace only for commands, identifiers, and code.
- Split long PowerShell into valid short lines when needed. A visual line wrap inside an unbreakable URL is treated as a defect.

## Color and accessibility

- The banner ships in explicit light and dark variants. GitHub chooses the matching asset with `<picture media="(prefers-color-scheme: …)">`.
- Measured text contrast in the banner ranges from **5.15:1 to 16.52:1**, meeting Apple's WCAG AA guidance of at least 4.5:1 for normal text.
- Color never carries meaning alone. Labels, arrows, icons, and surrounding prose repeat the information.
- The banner has descriptive alt text. The same product statement, roles, requirements, and install command appear as Markdown text.
- There is no autoplay or essential motion in static documentation.
- If animated assets are added later, motion must be purposeful, brief, optional, and unnecessary for understanding important information.

## Banner implementation

- Assets live in `docs/assets/` for English and Simplified Chinese, each with light and dark variants.
- Each SVG uses a 1200×320 `viewBox`, a 64-pixel outer safe margin, three role cards, and short labels with separate secondary lines.
- The **2026-12-27 audit found and fixed a real overflow defect**: the top-right status pill was narrower than `LOCAL · STDIO · MIT`. The pill is now wider, with the indicator and label realigned.
- All four final banner variants were rendered at 1200×320 and visually inspected after the fix.

## Diagram implementation

- `README.md` defaults to Simplified Chinese. `README.en.md` is the equivalent English page; both language switches point to the default Chinese page and the English page correctly.
- Delegation and review diagrams ship as [Chinese](assets/delegation-flow.zh-CN.svg) and [English](assets/delegation-flow.en.svg) pairs. They describe the current one-shot `agent_delegate` / `agent_revise` loop. The top title stays concise, with no duplicate subtitle or footer copy.
- Flow cards repeat a small set of size families: 840×88 for prompt and planning, 500×74 for routing branches, 620×108 for Worker and main-agent execution/review, 420×88 for decisions, 420×104 for revision and takeover actions, and 560×92 for delivery. Color is semantic and repeated in nearby prose: blue for main-agent work, cyan for Worker/retry, amber for routing or retained-fix decisions, red for the limit/no-progress stop, and green for acceptance/delivery.
- The `agent_revise` action is a full-size card. Its return path is one dashed cyan connector from left edge to Worker, with no overlapping solid or duplicate dashed line. The red failure decision points first to the blue main-agent takeover step and then to delivery.
- Timeline data-flow diagrams ship as [Chinese](assets/dataflow-timeline.zh-CN.svg) and [English](assets/dataflow-timeline.en.svg) pairs. All five T0–T4 cards share one size and type scale. The top dashed rail shows time, solid arrows show data handoff, and a single dashed loop from the outcome to `agent_revise` returns to T2 without crossing a card or another arrow. Its two-item legend is a slim 52-pixel full-width bar at the bottom rather than a large side panel.
- Async collaboration diagrams ship as [Chinese](assets/async-doorbell.zh-CN.svg) and [English](assets/async-doorbell.en.svg) pairs at 1600×1040. They separate the main agent, doorbell queue, 1-to-N Worker pool, main-agent-only capability execution, and the project Work Buffer. Card titles and bullets carry all meaning, so the diagram does not rely on floating connector labels or color alone.
- All connector strokes use explicit palette hex values. Never use semantic words such as `slate` or `amber` as SVG `stroke` values because browsers treat them as invalid colors and render only the marker. Connectors use 3.2-pixel strokes, primary loops use 3.5, and arrowheads use a 9-pixel marker size so short links keep a visible shaft.
- The flow diagrams were checked against current tool behavior and rendered at 1600×1360. Timeline diagrams use 1600×920 and async collaboration diagrams use 1600×1040. All six SVGs were inspected for clipping, overlap, line crossing, margins, bilingual parity, consistent type scale, and readable contrast.
- Apple HIG and the local `canvas-design` containment review were applied directly. The existing [Figma design](https://www.figma.com/design/Yu0MSKIdkoVLfuGt3ErxAH) remains the v2.1.1 editable desktop/mobile page source. The v2.1.2–v2.2.0 README and diagram changes could not be synced into Figma because the Starter MCP hit its account tool-call limit on 2026-12-27. Canva returned `This app connection requires reauthentication`; neither tool is claimed as an active source for the new diagrams.

## Figma design source

A composed Figma redesign was created with:

- Local color, spacing, and radius variables
- English and Chinese text styles
- Reusable role-card, workflow-row, badge, and mobile-step components
- Desktop 1440px and mobile 390px frames
- A primary install card, three-role explanation, visible workflow, quick-start section, and clearly separated dark technical section

The desktop layout rendered from Figma is kept as [the README layout preview](assets/readme-layout-preview.png). The Figma file uses Inter, Noto Sans SC, and JetBrains Mono because the Apple font license agreement was not accepted for this account. GitHub-facing assets use a system font stack with SF Pro fallback where available.

## Design review gates

Before merging a visual or documentation update:

- The product purpose and primary action are readable above the fold.
- The page contains no hidden or opaque command path.
- English and Chinese pages have equivalent order, claims, commands, and links.
- Light and dark assets both render without clipping or overflow.
- Long commands have an exact, executable narrow-screen form.
- Text contrast is measured on the actual background.
- Meaningful images have alt text and are not the sole source of critical instructions.
- Desktop and mobile layouts are rendered and inspected, not judged from source alone.
- Per-release requirements and evidence are recorded under `docs/releases/`.
- Every README change updates both `README.md` and `README.en.md`, and the automatic parity test must pass.
- Every visual change cites Figma, Canvas, Canva, and Apple HIG in review notes. Unavailable tools and the resulting fallback are recorded in the matching release file.
