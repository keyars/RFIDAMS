# Activity log

**Sidebar item:** Activity log · **Module colour:** Dark slate #334155 · **Design source:** `source/Activity.dc.html`

## Purpose
Tamper-evident record of every action, sign-in and export.

## Layout
- Header: green "Log checked · no gaps or edits" badge, **Export**.
- Tabs with counts: All activity, Security, Data changes.
- Filters: search (asset ID, user, IP, handheld), period, user, module, branch, from.
- Left: event table (When, Who, What happened with module tag and red "Security" tag, From = IP or handheld). Clicking a row selects it.
- Right: detail panel (event ID, metadata rows, **Changes** before → after, link to the related record, integrity note).

## Tabs, views and windows
- Window: **Export activity log** (period, CSV / Excel / JSON with chain proof, include diffs, include IPs).

## Rules shown in this design
- Entries can't be edited or deleted; each is chained to the previous one. Exporting the log is itself logged.

## Screenshots
- `screenshots/21-activity--tab-data-changes-6-932.png`
- `screenshots/21-activity--tab-security-214.png`
- `screenshots/21-activity--window-export.png`
- `screenshots/21-activity.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Activity log", "Export activity log", "Changes"
- **Column headers:** "When", "Who", "What happened", "From"
- **Buttons:** "Export", "×", "Cancel", "Start export"
- **Field labels:** "Search activity", "Period", "Format", "Include before → after values", "Include IP addresses and handheld IDs"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
