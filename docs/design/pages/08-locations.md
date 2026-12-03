# Locations

**Sidebar item:** Locations · **Module colour:** Teal #0D9488 · **Design source:** `source/Locations.dc.html`

## Purpose
Manage the location tree (Branch › Building › Floor › Room › Rack…) and location tags.

## Layout
- Header buttons: Level names, Import locations, **+ Add branch**.
- Left card: search, level legend, collapsible **tree** with counts; selected node in teal tint; hint "Drag a location onto another to move it…".
- Right: selected location header (code, path, Edit, Move to…, View assets, + Add room), KPI tiles (assets, last full audit, missing), **Settings for this location** (custodian, audit frequency, branch, time zone, created, status), child-locations table with audit-coverage bars, last audit badge and location tag state.

## Tabs, views and windows
- Windows: Add branch, Add room, Edit, **Move to…** (radio list of new parents, "What will change" box, in-progress audit warning, typed code confirmation, "Move with 54,612 assets"), Level names, Replace tag.

## Rules shown in this design
- Moves run in the background, keep codes, tags and history, and wait for in-progress audits.

## Screenshots
- `screenshots/09-locations--window-add-branch.png`
- `screenshots/09-locations--window-level-names.png`
- `screenshots/09-locations--window-move-to.png`
- `screenshots/09-locations--window-replace-tag.png`
- `screenshots/09-locations.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Locations 6 branches · 4,862 locations", "Floor 3", "Location tag", "Settings for this location", "Inside Floor 3 · 14 rooms"
- **Column headers:** "Location", "Type", "Assets", "Tagged", "Last audit", "Location tag"
- **Buttons:** "Level names", "Import locations", "+ Add branch", "Edit", "Move to…", "+ Add room", "Replace tag", "Download tag ZPL", "×", "+ Add level 6", "Cancel"
- **Field labels:** "Find a location", "Type", "Code Required", "Name Required", "Custodian", "Audit frequency", "No location tag for now", "Type the location code DXB-TA-F03 to confirm", "Reason"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
