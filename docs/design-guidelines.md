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
| **Flexibility** | README and banners provide English and Chinese variants, plus light and dark themes. |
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
6. Three-role explanation
7. Visible workflow and first run
8. Safety boundaries
9. Separator
10. Technical stack, tool list, profile shape, and deep links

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
