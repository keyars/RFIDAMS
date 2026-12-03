# RFID Asset Management — Admin panel design pack

This is the approved design of the React web admin, packed so Google Antigravity can build it exactly.

## What's inside
```
README.md                         ← this file
PROMPT-ANTIGRAVITY.md             ← the prompt to paste into Antigravity
.agents/rules/30-admin-ui-design.md  ← standing rule: the admin UI must follow this design
docs/design/
  00-overview.md                  ← principles, product rules, build order
  01-design-tokens.md             ← colours, type, spacing, radii, elevation, icons
  02-components.md                ← every shared component with exact styles
  03-layout-navigation-routes.md  ← shell, sidebar order, page map, routes, cross-links
  04-interaction-patterns.md      ← windows, approvals, background jobs, exports, formats, states
  05-screen-index.md              ← all 99 screenshots grouped by page
  06-acceptance-checklist.md      ← what "done" means for each page
  tokens/tokens.css, tokens.json  ← the design tokens as code
  pages/01…20-*.md                ← one spec per page (purpose, layout, tabs, windows, rules, exact text)
  screenshots/*.png               ← every page, tab, view and window
  source/*.dc.html                ← the original design files (reference only)
```

## How to add it to your project
1. Unzip into the root of your repository. It adds `docs/design/` and `.agents/rules/30-admin-ui-design.md` next to the docs pack and rules from the starter zip. Nothing existing is replaced.
2. Open Antigravity and paste the prompt from `PROMPT-ANTIGRAVITY.md`.
3. Review each page against its screenshots as Antigravity commits it.

## Pages covered (20)
Login · Two-step setup · Dashboard (+ Customize) · Asset register · Asset record · Add/edit asset · Import assets · Locations · Masters · Print tags (ZPL) · ZPL templates · Audits · Audit result · Missing · Operations · Reports · Devices · Users & Roles · Settings · Activity log.

Numbers and names in the screens are **sample data**. ZPL templates are **examples** until you supply the final format per tag.
