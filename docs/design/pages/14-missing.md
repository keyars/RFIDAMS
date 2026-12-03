# Missing assets

**Sidebar item:** Missing · **Module colour:** Red #DC2626 · **Design source:** `source/Missing.dc.html`

## Purpose
Work the list of missing assets until each is found, watched or written off.

## Layout
- Header: Export, **+ New watchlist**.
- Tabs: **Workbench (1,284)**, Watchlists (4), Recovered (64), Write-offs (3).
- Workbench: 4 KPI cards, age chips (All, 0–7, 8–30, 31–90, Over 90 days) + branch filter, dark bulk bar (Add to watchlist, Re-audit location, Request write-off), table (Asset, Last seen, Days, Value, Status badge). Right: **Watchlist hits** (live), **Missing by branch** bars.

## Tabs, views and windows
- Windows: **Request write-off** (selected assets, policy warning, reason, evidence, book value, approval chain You → Branch Manager → Finance, red "Send for approval"), **New watchlist**.

## Rules shown in this design
- Assets are marked Recovered automatically when any handheld reads them.

## Screenshots
- `screenshots/15-missing--tab-recovered.png`
- `screenshots/15-missing--tab-watchlists.png`
- `screenshots/15-missing--tab-write-offs.png`
- `screenshots/15-missing--window-new-watchlist.png`
- `screenshots/15-missing--window-request-write-off.png`
- `screenshots/15-missing.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Missing assets", "Watchlist hits", "Missing by branch"
- **Column headers:** "Asset", "Last seen", "Days", "Value", "Status", "Found at", "How", "Was missing", "When", "Request", "Assets", "Book value", "Approvals"
- **Buttons:** "Export", "+ New watchlist", "All branches ▾", "Add to watchlist", "Re-audit location", "Request write-off", "×", "Cancel"
- **Field labels:** "Name", "The 2 selected assets", "Every missing asset matching a filter (updates itself)", "Push to handhelds in", "Stop watching after", "Alert when found", "Reason Required", "Evidence and notes"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
