# Tags & Printing — print tags

**Sidebar item:** Tags & Printing · **Module colour:** Violet #7C3AED · **Design source:** `source/Tags-Print.dc.html`

## Purpose
Generate ZPL print files for chosen assets; track print batches; manage tag types.

## Layout
- Tabs: **Print tags**, Print batches, Tag types, ZPL templates (links to the template manager).
- Print tags: 4 numbered step cards — 1 Choose assets (chips + counts, Change), 2 Tag type (choice cards with size, template version, encodes EPC), 3 Print order and files (Walk order vs Asset code, labels per file), 4 Preview (label render + first 4 field values; ZPL escaping note). Footer: Save as tagging job only, **Generate 380 labels (.zpl)**.
- Right: Recent print batches (status badges Generating / Ready / Applied / Voided, progress, Download, Reprint).
- Print batches tab: batch list + batch detail (← All print batches, Download .zpl, Reprint selected, Void selected).
- Tag types tab: tag type cards/table.

## Tabs, views and windows
- none (full-page flow)

## Rules shown in this design
- "Applied" means confirmed on the handheld; printing alone never marks a tag as applied.
- Download links last 5 minutes; every download is logged.

## Screenshots
- `screenshots/11-tags-print--tab-print-batches.png`
- `screenshots/11-tags-print--tab-tag-types.png`
- `screenshots/11-tags-print.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Choose assets", "Tag type", "Print order and files", "Preview", "Recent print batches", "PB-2041", "Labels in print order", "Downloads"
- **Column headers:** "#", "asset_name", "barcode_value", "epc", "Batch", "Assets", "Tag type", "Labels", "Confirmed on handheld", "Created", "Status", "Asset", "Planned EPC", "State"
- **Buttons:** "Change", "Save as tagging job only", "Generate 380 labels (.zpl)", "All batches", "← All print batches", "Void selected", "Reprint selected", "Download .zpl"
- **Field labels:** "Walk order (room, then category)", "Asset code", "Labels per file"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
