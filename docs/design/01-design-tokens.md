# Design tokens — "Cobalt Signal"

All values are in `tokens/tokens.css` (CSS variables) and `tokens/tokens.json` (same names, grouped). Use the variables; do not invent new colours, sizes or radii. Screenshot: `screenshots/00-theme.png`.

## Colour

### Base
| Token | Value | Used for |
|---|---|---|
| `--c-primary` | `#1F5EFF` | Primary buttons, links, focus ring, selected radio/checkbox, Dashboard module |
| `--c-primary-hover` | `#1747C7` | Link and primary hover |
| `--c-navy` | `#0B1B3F` | Sidebar, main text, dark bulk-action bar, code editor background |
| `--c-navy-raised` | `#13285A` | Sidebar footer card ("3 handhelds scanning now") |
| `--c-surface` | `#F5F7FB` | App background |
| `--c-card` | `#FFFFFF` | Cards, tables, top bar, windows |
| `--c-subtle` | `#F7F9FC` | Table header rows, info boxes, inner list items |
| `--c-border` | `#E3E8F0` | Card borders, section dividers |
| `--c-border-input` | `#D5DCE8` | Inputs, selects, secondary buttons |
| `--c-row-divider` | `#EEF1F6` | Table row lines, neutral chips |
| `--c-row-selected` | `#F3F6FD` | Selected table row |

### Text
`--c-text #0B1B3F` (main) · `--c-text-2 #33415C` (table cells) · `--c-text-muted #4A5A78` (labels) · `--c-text-faint #6B7A95` (hints) · `--c-text-disabled #8E9BB8`. Sidebar: `--c-sidebar-text #C9D3E6`, group labels `#6F7FA0` uppercase 11 px, letter-spacing 0.08em.

### Status
| Meaning | Background | Text | Solid |
|---|---|---|---|
| Success (Active, Verified, Ready, Found, Approved) | `#E7F6EC` | `#126B34` | `#16A34A` |
| Danger (Missing, Locked, Disabled, Errors) | `#FDEEEE` | `#A61B1B` | `#DC2626` (destructive button `#B42318`, outline border `#F3C1C1`) |
| Warning (Waiting, Invited, To review, With warnings) | `#FEF6E0` | `#8A4B00` | `#CA8A04` |
| Neutral (Expired, Not started, Deactivated, Built-in) | `#EEF1F6` | `#3B4A63` | — |
| Module-coloured (In progress, Pilot, Custom role…) | module tint | module text | module hex |

### Module colours
| Module | Solid | Tint | Text on tint |
|---|---|---|---|
| Dashboard | `#1F5EFF` | `#EEF3FF` | `#1747C7` |
| Assets | `#0284C7` | `#EAF5FC` | `#035C8F` |
| Locations | `#0D9488` | `#E8F6F4` | `#0B6E66` |
| Masters | `#CA8A04` | `#FCF6E6` | `#855A02` |
| Tags & Printing | `#7C3AED` | `#F3EEFE` | `#5B21B6` |
| Audits | `#16A34A` | `#EAF7EF` | `#126B34` |
| Missing | `#DC2626` | `#FDEEEE` | `#A61B1B` |
| Operations | `#EA580C` | `#FEF1E9` | `#9A3A06` |
| Reports | `#DB2777` | `#FDEDF4` | `#A01A56` |
| Devices | `#4338CA` | `#EEEDFB` | `#3730A3` |
| Users & Roles | `#A21CAF` | `#F8EBFA` | `#7E1690` |
| Settings | `#475569` | `#EFF2F6` | `#334155` |
| Activity log | `#334155` | `#EEF1F6` | `#1E293B` |

Charts use module colours for series (e.g. Audit activity: Found = Audits green, Missing = Missing red; Reports chart: Coverage = Reports pink, Found = Navy). Never use more than 6 series colours in one chart.

## Typography

- **Headings:** Plus Jakarta Sans 600/700/800. **Body:** Inter 400/500/600/700. **Codes** (EPC, TID, ZPL, API key, location codes): monospace.
- Load both from Google Fonts (or self-host the same files): `Plus Jakarta Sans:wght@600;700;800` and `Inter:wght@400;500;600;700`.

| Role | Font | Size / weight |
|---|---|---|
| Page title (h1) | Heading | 24 / 800 |
| Record title (asset, handheld, user) | Heading | 20 / 800 |
| Window title | Heading | 19 / 800 |
| Card / section title (h2) | Heading | 16–17 / 700 |
| KPI number | Heading | 26 / 800 (Dashboard 28) |
| Body, inputs, buttons | Inter | 14 / 400 (buttons 600) |
| Table cells, chips, small buttons | Inter | 13 / 400–600 |
| Table header, hints, badges | Inter | 12 / 600 (header colour `#4A5A78`) |
| Field label in detail grids | Inter | 11–12 / 600 uppercase, letter-spacing 0.04em, `#6B7A95` |
| Breadcrumb | Inter | 12 / 400 `#4A5A78` |

## Spacing, radii, elevation

- Main content padding `24px 32px 40px`; max width 1440 px. Gap between sections 16 px; between KPI cards 12 px. Card padding 18 px (compact 14–16 px).
- Radii: buttons and inputs 10 px, small buttons and filter chips 9 px, cards and tables 14 px, inner panels 12 px, windows 18 px, badges/chips/progress bars/avatars pill (999 px).
- Shadows only on windows (`0 24px 60px rgba(11,27,63,.30)`) and popovers/menus (`0 12px 32px rgba(11,27,63,.16)`). Window backdrop `rgba(11,27,63,.50)`.
- Control heights: inputs and header buttons 40 px; window footer buttons 42 px; small buttons 34–38 px; filter chips 34–36 px.

## Icons

Line icons, 24 × 24 viewBox, `stroke-width` 1.8–2, round caps and joins, no fill. Each module's icon path is in `source/*.dc.html` (the `var M = {…}` block, key `d`). Lucide icons are a close match if a library is wanted; keep stroke width 2 and size 16 (sidebar), 24 (page tile), 20 (window tile).
