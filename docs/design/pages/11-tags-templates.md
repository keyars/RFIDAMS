# ZPL template manager

**Sidebar item:** Tags & Printing › templates · **Module colour:** Violet #7C3AED · **Design source:** `source/Tags-Templates.dc.html`

## Purpose
Edit and version the ZPL template for each tag type. Current templates are **examples**; the owner will supply final formats per tag.

## Layout
- Header: template name + version, Test download (sample asset), Discard changes, **Save as v4**.
- Left: template list + "+ New template".
- Middle: placeholder chips to insert (`{{asset_name}}`, `{{barcode_value}}`, `{{qr_value}}`, `{{epc}}`, `{{location}}`, `{{asset_code}}`), navy code editor with line numbers, meta line (dpi, label dots, encodes EPC).
- Right: **Safety checks** (5 checks with green ticks + amber warning about forbidden commands), **Versions** list.

## Tabs, views and windows
- Window: New template (name, tag type, size, dpi, start from).

## Rules shown in this design
- See ZPL safety in `04-interaction-patterns.md`.

## Screenshots
- `screenshots/12-tags-templates--window-new-template.png`
- `screenshots/12-tags-templates.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "On-metal 50 × 20 mm · template v3", "Safety checks", "Versions", "New ZPL template"
- **Column headers:** —
- **Buttons:** "Test download (sample asset)", "Discard changes", "Save as v4", "ZPL templates", "+ New template", "×", "Cancel", "Create and open editor"
- **Field labels:** "Tag type", "Template name", "Printer resolution", "Label size (dots)", "Copy On-metal 50 × 20 · v3 (encodes EPC)", "Paste ZPL from your label software", "Blank (^XA … ^XZ)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
