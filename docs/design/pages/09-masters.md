# Masters

**Sidebar item:** Masters · **Module colour:** Amber #CA8A04 · **Design source:** `source/Masters.dc.html`

## Purpose
Reference lists that drive the register: categories, sub-categories, manufacturers, models, vendors, GLs, cost centres, employees, custom fields, lookup lists, tag types.

## Layout
- Header: Export, Import, **+ Add <item>** (label follows the selected list).
- Left: list menu with counts (11 lists), selected in amber tint.
- Middle: list table with search and Active ▾ filter (Categories: icon, name + code, sub-cats, assets, default tag, depreciation).
- Right: **edit panel** for the selected row (code, name, default tag type, default GL, depreciation, audit every) + **Custom fields** list with type/required/on-handheld chips and drag handles, "+ Add field"; Deactivate / Cancel / Save.

## Tabs, views and windows
- Windows: Add field (type, required, show on handheld, options), Import (file + mapping).

## Rules shown in this design
- Items in use can be deactivated but never deleted.

## Screenshots
- `screenshots/10-masters--window-add-field.png`
- `screenshots/10-masters--window-import.png`
- `screenshots/10-masters.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Masters", "Categories · 18 active"
- **Column headers:** "Category", "Sub-cats", "Assets", "Default tag", "Depreciation", "Audit every"
- **Buttons:** "Export", "Import", "Active ▾", "×", "+ Add field", "✎", "Deactivate", "Cancel", "Save", "Change file"
- **Field labels:** "Search categories", "Code", "Name", "Default tag type", "Default GL", "Depreciation", "Audit every", "Search", "Label shown to users", "Key (for import and API)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
