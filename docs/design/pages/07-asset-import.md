# Import assets

**Sidebar item:** Assets › import · **Module colour:** Sky #0284C7 · **Design source:** `source/Asset-Import.dc.html`

## Purpose
Bulk-load assets from Excel with a dry run first.

## Layout
- Wizard header with 4 step cards: Upload file ✓, Map columns ✓, **Check rows** (current), Import (background job).
- Summary card: file name, rows, mapped columns + 4 result tiles: Ready to import (green), With warnings (amber), Errors (skipped) (red), Duplicates (your choice) (grey).
- "Rows that need attention" table: Row, Column, Value in file (monospace), Problem, Result badge; Download error file (.xlsx).
- Right: Column mapping card (file column → field, Edit), Import options checkboxes, primary **Import 12,289 assets**.

## Tabs, views and windows
- Download Excel template button in the header.

## Rules shown in this design
- Dry run saves nothing. Formulas in the file are never run (`=HYPERLINK(...)` stored as text).
- Import runs in the background with progress in the jobs tray.

## Screenshots
- `screenshots/08-asset-import.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Import assets", "Rows that need attention", "Column mapping", "Import options"
- **Column headers:** "Row", "Column", "Value in file", "Problem", "Result"
- **Buttons:** "Download Excel template", "Download error file (.xlsx)", "Edit", "Import 12,289 assets"
- **Field labels:** "Skip rows with errors and import the rest", "Update existing assets when the asset code matches", "Queue imported assets for tagging"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
