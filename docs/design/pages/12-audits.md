# Audits

**Sidebar item:** Audits · **Module colour:** Green #16A34A · **Design source:** `source/Audits.dc.html`

## Purpose
Plan audits, assign them to handheld teams, follow progress, review results. Counting happens on the handheld only.

## Layout
- Header: Assign tasks, **+ New audit plan**.
- Tabs: **Today** (5 KPI cards; Today's tasks table with progress bars and status; Active plans cards; Next 7 days strip), **Plans**, **Calendar**, **To review (5)**, **Full audit board** (all branches at once).

## Tabs, views and windows
- Windows: New audit plan (type: Scheduled / Full / Spot, scope, frequency, blind option, assign), Assign tasks.

## Rules shown in this design
- Status flow: Not started → In progress → To review → Approved (or Re-audit). Overdue in red.
- Blind audits hide the expected list from counters.

## Screenshots
- `screenshots/13-audits--tab-calendar.png`
- `screenshots/13-audits--tab-full-audit-board.png`
- `screenshots/13-audits--tab-plans.png`
- `screenshots/13-audits--tab-to-review.png`
- `screenshots/13-audits--window-assign-tasks.png`
- `screenshots/13-audits--window-new-audit-plan.png`
- `screenshots/13-audits.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Audits", "Today's tasks · Thu 3 Dec", "Active plans", "Next 7 days", "December 2026", "Thu 3 Dec · 22 tasks"
- **Column headers:** "Location", "Plan", "Assigned", "Progress", "Status", "Type", "Scope", "Rule", "Found", "Missing", "Value missing", "Submitted"
- **Buttons:** "Assign tasks", "+ New audit plan", "All branches ▾", "All statuses ▾", "All plans", "‹", "›", "×", "All branches (4,862) ▾", "All categories ▾", "Cancel"
- **Field labels:** "Plan name", "Locations All branches (4,862) ▾", "Categories All categories ▾", "Cover every location every", "Weighting", "Assign to", "Working days", "Team or person", "Handheld (optional)", "Due", "Split large locations"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
