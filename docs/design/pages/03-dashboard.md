# Dashboard

**Sidebar item:** Dashboard · **Module colour:** Cobalt · **Design source:** `source/Dashboard-A.dc.html` + `source/Dashboard-Customize.dc.html`

## Purpose
Morning overview for admins and managers: totals, tagging, audits, missing, handhelds, quick actions, live scanning.

## Layout
- Header: "Dashboard" + amber "SAMPLE DATA" pill, sub-line "All branches · <weekday date>", buttons Export and **Customize widgets** (primary).
- KPI row (6 cards): Total assets, Tagged %, Audited today, Audit coverage · 30 d, Missing assets, Handhelds online. Each has a module icon tile, delta pill and sparkline.
- Row 2: **Tagging progress** donut (Verified / Tagged / Tag printed / Not tagged) + "Print tags" link; **Audit activity · last 14 days** stacked bars (Found green, Missing red).
- **Quick actions** grid (6 tiles in module tints): Add asset, Import assets, Download ZPL tags, Plan an audit, New watchlist, Enrol handheld.
- Row 3: **Missing assets by age** bars, **Assets by category** donut, **Live scan sessions** (ring progress per handheld session, Audit/Tagging badge, "Live" dot).
- Further down (see source): audits due, recent activity.

## Tabs, views and windows
- **Customize widgets** opens the drawer (page `Dashboard-Customize`): show/hide and reorder widgets, Reset to default. Saved per user.

## Rules shown in this design
- Every number respects the branch switcher in the top bar.
- Live widgets refresh automatically (no page reload).

## Screenshots
- `screenshots/03-dashboard.png`
- `screenshots/04-dashboard-customize--customize-drawer.png`
- `screenshots/04-dashboard-customize.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Dashboard", "Tagging progress", "Audit activity · last 14 days", "Quick actions", "Missing assets by age", "Assets by category", "Live scan sessions", "Audit coverage by branch · last 12 weeks", "Due soon", "Recent activity"
- **Column headers:** —
- **Buttons:** "Export"
- **Field labels:** —

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
