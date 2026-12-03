# Components

Build these once and reuse them on every page. Styles are exact values from the design; token names refer to `tokens/tokens.css`.

## 1. App shell
- **Layout:** flex row. Sidebar 248 px fixed width, full height, `--c-navy`. Content column fills the rest, background `--c-surface`.
- **Sidebar** (screenshot: any module page):
  - Brand block: 36 px Cobalt tile (radius 10) with the antenna icon, "RFID Asset Management" (heading 15/800 white) and "Admin control panel" (12 px `#8E9BB8`).
  - Groups with uppercase labels: **Overview** (Dashboard) · **Register** (Assets, Locations, Masters) · **RFID** (Tags & Printing, Audits, Missing) · **Operations** (Operations, Reports) · **Administration** (Devices, Users & Roles, Settings, Activity log).
  - Item: 8 × 10 px padding, radius 10, 28 px icon tile in the module colour (radius 8, white 16 px icon), label 14/500 `#C9D3E6`. Active item: background `rgba(255,255,255,.09)`, label white. Optional red count badge (Missing: "1,284").
  - Footer card `#13285A`, radius 12: green live dot + "3 handhelds scanning now", sub-line "Last sync 40 s ago · 14 of 18 online". Live data in the real app.
- **Top bar:** white, bottom border `--c-border`, padding 14 × 32. Global search (40 px, placeholder "Search assets by code, name, serial or EPC"), branch switcher button "All branches ▾", background-jobs icon button, notifications icon button, user chip (avatar initials on `#EEF3FF` + "Company Admin").

## 2. Page header
- 44 × 44 icon tile in the module colour (radius 12, white 24 px icon) + breadcrumb line (12 px `#4A5A78`, links Cobalt) + h1 (24/800).
- Optional count after the title in module text colour (Assets: "1,248,560").
- Optional status badge after the title (Audit result: "Waiting for approval").
- Right side: secondary buttons, then one primary button (Cobalt) at the far right.

## 3. Tabs
- Row with a bottom border `--c-border`; each tab is 40 px high, 0 × 14 px padding, 14/600. Selected tab: 2 px bottom border in the **module colour**, text in module text colour. Unselected: `#4A5A78`.
- Optional count pill after the label (`#EEF1F6` / `#3B4A63`, 12 px; a warning count uses the warning colours).
- Use `role="tablist"` / `role="tab"` / `aria-selected`.
- Some "tabs" link to a sibling page (Tags & Printing ↔ ZPL templates); they look the same.

## 4. Settings-style side menu (Settings, Masters)
White card, 8 px padding. Item: 10 × 12 px, radius 10, title 14/600 + description 12 px `#6B7A95`. Selected: background `#EEF1F6` (Settings) or module tint (Masters), `aria-current="page"`. The Masters item shows a count on the right.

## 5. KPI card
White card, radius 14, padding 14 × 16. Label 13 px `#4A5A78` (optionally with an 8 px status dot), value heading 22–26/800 (coloured when meaningful: red for overdue/missing, amber for waiting, green for received), sub-line 12 px `#6B7A95`. The Dashboard variant adds a module icon tile top-right, a delta pill ("+2,140 this week") and a sparkline.

## 6. Buttons
| Kind | Style |
|---|---|
| Primary | `#1F5EFF`, white 14/600, height 40, padding 0 16, radius 10. One per header or footer. |
| Secondary | White, 1 px `#D5DCE8`, text `#0B1B3F` 14/600 (13/600 when small). |
| Destructive (solid) | `#B42318` white (window confirm: Disable, Deactivate, Send for approval). |
| Destructive (outline) | White, border `#F3C1C1`, text `#B42318` (Disable or wipe, Deactivate, Reject). |
| Approve | Green `#16A34A` solid (Approve result). |
| Link button | No border or background, 13/600 Cobalt ("Edit schedule", "← All handhelds", "Resend"); red for "Revoke", "Cancel". |
| Icon button | 40 × 40, white, border `#D5DCE8`, radius 10. Must have `aria-label`. |
| Module action | Solid module colour for module-specific confirms (Queue for re-tagging = Tags violet, Roll out to all = Devices indigo, Reset = Users purple). |

## 7. Inputs
- Text, select, search: height 40, padding 0 10, border `#D5DCE8`, radius 10, 14/400. Label above, 13/600, gap 6.
- Textarea: same border, padding 10, resizable vertically.
- Checkbox and radio: native, accent Cobalt. "Choice card" radios: padding 12, radius 10, selected = 2 px module-colour border + module tint background.
- Search inside a card: 36 px, magnifier icon, placeholder text.
- Typed confirmation input (Move location): empty input; confirm stays disabled until the code matches.

## 8. Filter chips
- Height 34–36, radius 9, 13/600, ending "▾".
- **Applied filter:** module tint background, module border, module text ("Location: Dubai HQ › Floor 3 ▾").
- **Empty filter:** white with `#D5DCE8`.
- "+ Filter": dashed border.
- "More filters": a link.

## 9. Badges and pills
- Status badge: padding 3 × 8, pill, 12/600, status colours from tokens. Optional 6 px leading dot (Devices status).
- Count pill on tabs and nav: see §3 and §1.
- Code chip: module tint, monospace 12 px (ZPL placeholders like `{{asset_name}}`).

## 10. Data table
- Card wrapper (white, border, radius 14, overflow hidden, horizontal scroll inside).
- Header row `#F7F9FC`, 12/600 `#4A5A78`, padding 10 × 12 (16 at the edges).
- Rows: 1 px `#EEF1F6` top border, padding 10–12, 13 px.
- Primary column: Cobalt 13/700 link (asset code, handheld, user, transfer) with a grey sub-line.
- Numbers are right-aligned with tabular figures.
- Selected row: `#F3F6FD`. Checkbox column for bulk actions.
- Footer: "Showing 1–10 of 412 · 50 per page" with Previous / Next.
- **Bulk-action bar:** dark navy bar above the table: "3 selected", "Select all 412 matching", and action buttons (first one primary, others outline-on-dark).

## 11. Detail panels
- **Side detail panel (Assets register):** a 320 px card on the right with close ×, photo, QR, status badges, mini-tabs (Details, Tags, Timeline, Documents), and Edit / Open full record buttons.
- **Detail grid:** 2–3 columns of label (uppercase 11 px `#6B7A95`) and value (14 px).
- **Activity side panel:** event tag, title, key/value rows, before → after diff chips (old struck-through on red tint, new on green tint), a link to the related record.

## 12. Windows (modals)
- **Backdrop:** `rgba(11,27,63,.5)`. Clicking it does nothing; close with × or Cancel; Esc closes.
- **Window:** white, radius 18, shadow-window, width 540–580 px (max 100% − 32 px), top 120 px.
- **Header:** 40 px icon tile in module tint with the module icon (red tint for destructive), title 19/800, subtitle 13 px `#4A5A78`, close × (34 px, `#F3F5F9`, `aria-label="Close"`).
- **Body:** padding 18 × 22, gap 14. Always ends with an info box: grey `#F7F9FC` for facts, amber `#FEF6E0` / `#8A4B00` for warnings.
- **Footer:** top border, right-aligned: Cancel (secondary) + confirm (primary, destructive or module colour). Confirm labels say the action ("Send invite", "Start rollout", "Move with 54,612 assets").
- **Accessibility:** `role="dialog"`, `aria-modal="true"`, `aria-label` = title, focus trapped, focus returns to the opener.

## 13. Drawer
Right-side panel over the page (Dashboard › Customize widgets): list of widgets with show/hide toggles and drag handles, "Reset to default".

## 14. Charts
- **Donut:** 120–140 px, 18 px ring, centre value heading 22/800 with a caption. Legend: 10 px squares (radius 3), label, right-aligned value.
- **Bar and grouped bar:** rounded 3 px tops, light grid lines `#EEF1F6`, axis labels 10 px `#6B7A95`, legend top-right.
- **Sparkline:** 1.5 px line in the module colour, no axes.
- **Line with forecast** (Asset › Financial): solid past, dashed future, "Today" point with a label.
- **Progress bar:** 6–8 px pill track `#EEF1F6`, fill in the module colour (or status colour).
- **Ring progress:** for live scan sessions and audit results (99.7% found).
- Every chart has `role="img"` and an `aria-label` that says what it shows.

## 15. Lists and cards inside pages
- **Timeline:** coloured 8 px dots per event type, title 13–14 px, meta 12 px.
- **Steps:** numbered 26 px circles (module tint) + title + description (Enrolment, Transfer "How it works", Print tags 1–4).
- **Wizard header:** 4 step cards; done = green check, current = module-tint card with a numbered circle, next = grey (Import assets).
- **Tree** (Locations): indented rows with expand chevrons, type icon, name, count; the selected node is highlighted in the module tint.
- **Code editor** (ZPL): navy background, line numbers `#6F7FA0`, placeholders highlighted in amber `#FBBF24`.

## 16. Empty, loading and error states
Not drawn as separate screens; build them in the same style:
- **Empty:** centred inside the card, 40 px module-tint icon tile, one line of text, one primary action.
- **Loading:** skeleton bars `#EEF1F6` in the same layout (no spinners in tables).
- **Error:** red info box (`#FDEEEE` / `#A61B1B`) at the top of the card with a Retry link.
- **Form errors:** under the field in 12 px `#A61B1B` (see Login "Preview error state").
