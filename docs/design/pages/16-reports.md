# Reports

**Sidebar item:** Reports · **Module colour:** Pink #DB2777 · **Design source:** `source/Reports.dc.html`

## Purpose
Catalogue of reports, a viewer with filters and chart, saved and scheduled reports, background exports.

## Layout
- Tabs: **All reports** (8 group cards in module colours with report buttons), Saved and scheduled (table with schedule badge, recipients, last sent, Edit schedule), Exports (cards with format icon, Running progress / Ready Download / Expired).
- Viewer (from any report): ← All reports, Save view, Schedule email, **Export**; pink filter chips; grouped bar chart (Coverage % pink, Found % navy); table with an "All branches" total row.

## Tabs, views and windows
- Windows: **Schedule email** (how often, time, format, period, recipients = users/roles only), **Export** (Excel / PDF / CSV, include chart, asset-level rows).

## Rules shown in this design
- Emails carry a sign-in link, never the file; recipients only see their branches.
- Exports kept 7 days; download links expire after 5 minutes; downloads are logged; CSV/Excel injection guarded.

## Screenshots
- `screenshots/17-reports--report-viewer.png`
- `screenshots/17-reports--tab-exports.png`
- `screenshots/17-reports--tab-saved-and-scheduled.png`
- `screenshots/17-reports--window-export.png`
- `screenshots/17-reports--window-schedule-email.png`
- `screenshots/17-reports.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Audit coverage and accuracy by branch · November 2026"
- **Column headers:** "Branch", "Locations audited", "Coverage", "Assets expected", "Found", "Missing value", "Saved report", "Schedule", "Sent to", "Last sent"
- **Buttons:** "← All reports", "Save view", "Schedule email", "Export", "+ Filter", "Edit schedule", "Download", "×", "Cancel"
- **Field labels:** "Find a report", "How often", "Time", "Format", "Period", "Excel", "PDF", "CSV", "Include the chart (PDF and Excel)", "Include asset-level rows (1.2M rows · runs in the background)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
