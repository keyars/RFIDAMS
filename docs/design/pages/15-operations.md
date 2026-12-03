# Operations

**Sidebar item:** Operations · **Module colour:** Orange #EA580C · **Design source:** `source/Operations.dc.html`

## Purpose
Transfers between branches, check-outs to employees, maintenance and disposals.

## Layout
- Header: Export, **+ New transfer** (label follows the tab).
- Tabs with counts: **Transfers**, Check-outs, Maintenance, Disposals.
- Transfers: 4 KPI cards, transfer table (TR code link, route, assets, requested, status), "How a transfer works" steps. Transfer detail (TR-121): ← All transfers, Print delivery note, Resolve discrepancy.
- Check-outs: check-out list + employee clearance. Maintenance: due/overdue schedule. Disposals: requests and approvals.

## Tabs, views and windows
- Windows: New transfer, Schedule maintenance, Employee clearance. (Disposal requests start from the asset record › More › Request disposal.)

## Rules shown in this design
- Scan out and scan in happen on handhelds; anything not scanned in is a discrepancy.

## Screenshots
- `screenshots/16-operations--tab-check-outs.png`
- `screenshots/16-operations--tab-disposals.png`
- `screenshots/16-operations--tab-maintenance.png`
- `screenshots/16-operations--transfer-detail.png`
- `screenshots/16-operations--window-clearance.png`
- `screenshots/16-operations--window-new-transfer.png`
- `screenshots/16-operations--window-schedule.png`
- `screenshots/16-operations.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "TR-121 · Dubai HQ → Abu Dhabi", "48 assets", "Details"
- **Column headers:** "Asset", "Dispatched", "Received", "Result"
- **Buttons:** "Export", "← All transfers", "Print delivery note", "Resolve discrepancy", "×", "Cancel"
- **Field labels:** "From", "To", "Reason", "Needed by", "Pick from the register (24 selected)", "Decide when scanning out on the handheld", "Applies to", "Type", "Every", "Done by", "Certificate required (upload when the service is recorded)", "Remind the location custodian 14 days before"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
