# Asset record

**Sidebar item:** Assets › record · **Module colour:** Sky #0284C7 · **Design source:** `source/Asset-Detail.dc.html`

## Purpose
Everything about one asset.

## Layout
- Header: photo tile, breadcrumb, asset name (heading 24/800), code + badges (status, tag state, condition). Buttons: Download tag ZPL, **More ▾**, **Edit asset** (primary).
- Tabs: **Overview** (Identification, Location and custody, Purchase and finance, Warranty and custom fields; right column RFID tag card with EPC/TID and Timeline), **Financial** (4 KPI cards, book-value line chart with dashed forecast, Purchase card, Depreciation schedule table with GL posting), **Tags**, **Timeline**, **Documents (3)**, **Maintenance**, **Audits (14)**.

## Tabs, views and windows
- **More ▾** menu: Correct location (record fix), Record service, Upload document, Report tag damaged, Request disposal (red). Each opens a window (screen `06-asset-detail--window-report-tag-damaged`).

## Rules shown in this design
- Financial tab shows only to roles with the "view financial" permission.
- Report tag damaged queues re-tagging; the current tag stays active until a handheld binds the new one.

## Screenshots
- `screenshots/06-asset-detail--more-menu.png`
- `screenshots/06-asset-detail--tab-audits-14.png`
- `screenshots/06-asset-detail--tab-documents-3.png`
- `screenshots/06-asset-detail--tab-financial.png`
- `screenshots/06-asset-detail--tab-maintenance.png`
- `screenshots/06-asset-detail--tab-tags.png`
- `screenshots/06-asset-detail--tab-timeline.png`
- `screenshots/06-asset-detail--window-report-tag-damaged.png`
- `screenshots/06-asset-detail.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Dell Latitude 7450", "RFID tag", "Timeline", "Book value over its useful life", "Purchase", "Depreciation schedule", "Current tag", "Last reads", "Tag history", "Photos", "Documents", "Preventive schedule", "Warranty and contracts", "Service log", "Audit history"
- **Column headers:** "Period", "Opening", "Depreciation", "Closing", "GL posting", "EPC", "State", "Bound", "Ended", "Reason", "File", "Type", "Uploaded", "Scan", "Actions", "Date", "Done by", "Notes", "Cost", "Audited location", "Plan", "Result", "Counted by"
- **Buttons:** "Download tag ZPL", "More ▾", "All events", "Export schedule", "Reprint label", "Report tag damaged", "+ Add photo", "Upload document", "Change for this asset", "Record service", "×", "browse", "Dubai HQ › Tower A › Floor 3 › Room 304 ▾", "Cancel"
- **Field labels:** "Service date", "Type", "Done by", "Cost (AED)", "What was done", "Asset stays In use", "Attach service report", "Label damaged or peeling", "Can't be read by the handheld", "Tag removed or missing from asset", "Add a replacement label to the next print batch", "Correct location Dubai HQ › Tower A › Floor 3 › Room 304 ▾", "Reason Required", "Note", "Method", "Expected value (AED)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
