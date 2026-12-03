# Asset register

**Sidebar item:** Assets · **Module colour:** Sky #0284C7 · **Design source:** `source/Assets.dc.html`

## Purpose
Find, filter and act on assets at 1M+ scale.

## Layout
- Header: icon tile, breadcrumb "Register / Assets", title "Asset register" + total count, buttons Export, Import assets, **+ Add asset**.
- Saved-view tabs with counts: All assets, Untagged, Missing, Checked out, Added this week, "+ Save view".
- Filter chips: Location, Category (applied = sky tint), Status, Tag state, Custodian, Last audited, "More filters"; result line "412 match · …".
- Dark bulk-action bar when rows are selected: "3 selected", "Select all 412 matching", Download ZPL tags (primary), Queue for tagging, Edit fields, Assign custodian, Add to audit, More.
- Table: checkbox, Asset (code link + name + serial), Category, Location, Status badge, Tag badge (Verified / Tagged / Tag printed / Not tagged), Last seen. Pagination footer.
- Right **side panel** for the focused asset: photo, QR, badges, mini-tabs Details / Tags / Timeline / Documents, Edit and **Open full record**.

## Tabs, views and windows
- Saved views are tabs; the side panel has its own 4 tabs (screens `05-assets--tab-*`).

## Rules shown in this design
- Queue for tagging sends assets to the handheld tagging queue; tags are bound on the handheld only.
- "Select all N matching" runs bulk actions as a background job.

## Screenshots
- `screenshots/05-assets--tab-checked-out.png`
- `screenshots/05-assets--tab-documents.png`
- `screenshots/05-assets--tab-missing.png`
- `screenshots/05-assets--tab-tags.png`
- `screenshots/05-assets--tab-timeline.png`
- `screenshots/05-assets--tab-untagged.png`
- `screenshots/05-assets.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Asset register 1,248,560"
- **Column headers:** "Asset", "Category", "Location", "Status", "Tag", "Last seen"
- **Buttons:** "Export", "+ Save view", "More filters", "Select all 412 matching", "Previous", "Next", "×", "Details", "Tags", "Timeline", "Documents"
- **Field labels:** —

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
