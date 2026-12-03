# Admin panel design — overview

This folder is the **approved design** for the React web admin of the RFID Asset Management System. The web admin must look and behave like these screens. When a screen here and a written spec disagree, follow the **screenshot**, then tell the owner about the mismatch.

## What is in this folder

| Path | What it is | How to use it |
|---|---|---|
| `00-overview.md` | This file: principles and rules | Read first |
| `01-design-tokens.md`, `tokens/tokens.css`, `tokens/tokens.json` | Colours, fonts, sizes, radii, shadows | Import `tokens.css` once; use only these values |
| `02-components.md` | Every reusable component, with its exact styles | Build these first, then pages |
| `03-layout-navigation-routes.md` | App shell, sidebar, top bar, page map and routes | Build the shell and routing from this |
| `04-interaction-patterns.md` | Windows, confirmations, approvals, background jobs, exports, states | Apply on every page |
| `05-screen-index.md` | Every screenshot, grouped by page | Use as the visual checklist |
| `06-acceptance-checklist.md` | How to check a page matches the design | Run before marking a page done |
| `pages/*.md` | One spec per page: purpose, layout, tabs, windows, data, rules, exact text | Build each page from its spec + screenshots |
| `screenshots/*.png` | 99 screenshots of every page, tab, view and window at 1466 px wide | The visual truth |
| `source/*.dc.html` | The design files themselves (HTML with inline styles) | Look up an exact style value; never ship them |

## Design principles

1. **One base colour, one colour per module.** The base is Cobalt `#1F5EFF` on a navy sidebar `#0B1B3F` and a light surface `#F5F7FB`. Each module has its own colour (Assets sky blue, Locations teal, Masters amber, Tags violet, Audits green, Missing red, Operations orange, Reports pink, Devices indigo, Users purple, Settings slate, Activity log dark slate). The module colour appears in: its sidebar icon tile, its page-title icon tile (44 × 44), its active tab underline, its filter chips and its soft tints. **Primary buttons are always Cobalt**, whatever the module. Destructive buttons are always red.
2. **Professional and calm, not "template".** Flat white cards with a 1 px border `#E3E8F0` and a 14 px radius. No gradients, no glassmorphism, no heavy shadows (only windows and popovers have a shadow). Headings in Plus Jakarta Sans, everything else in Inter.
3. **Numbers first.** KPI cards lead each page. Use tabular figures for numbers in tables (`font-variant-numeric: tabular-nums`). Large counts use thousands separators (1,248,560). Money shows the currency code first (`AED 5,850.00`).
4. **Every action explains its effect.** Windows (modals) carry a grey or amber info box that says what will happen, what is kept, and what is logged.
5. **Scanning happens only on the handheld.** The web admin never scans, never binds a tag, never runs an audit. It plans, reviews, approves, prints ZPL, and manages data. Copy in the design says this where it matters ("Tags are bound and replaced on the handheld only").
6. **Security is visible.** Typed confirmation for big moves, a second approver for write-offs and handheld wipes, nobody approves their own request, "every change is logged" notes, download links that expire.
7. **Sample data.** Every page shows a small amber "Sample data" label beside the breadcrumb. In the real app, remove that label and bind to live data. Keep all layouts, spacing and states.

## Fixed product rules the UI depends on

- Audits, scanning, tag assignment and tag replacement are done **only in the mobile app on the Chainway handheld**. The web admin shows their progress and results.
- Tags are downloaded for printers as **ZPL**. The format per tag type comes from the ZPL template manager (the current templates are examples; the owner will supply final formats).
- Scale: 1,000,000+ assets and 1,000+ assets per location. Every list is server-paginated, filterable and exportable in the background.

## Build order for the admin UI

1. Tokens → base components (`02-components.md`).
2. App shell: sidebar, top bar, page header, routing (`03-layout-navigation-routes.md`).
3. Sign-in pages (Login, two-step setup).
4. Pages in sidebar order: Dashboard → Assets (register, record, add/edit, import) → Locations → Masters → Tags & Printing → Audits → Missing → Operations → Reports → Devices → Users & Roles → Settings → Activity log.
5. For each page: build every tab, view and window shown in `05-screen-index.md`, then run `06-acceptance-checklist.md`.
