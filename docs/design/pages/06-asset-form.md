# Add / edit asset

**Sidebar item:** Assets › form · **Module colour:** Sky #0284C7 · **Design source:** `source/Asset-Form.dc.html`

## Purpose
Create or edit one asset by hand.

## Layout
- Full-page form in white section cards: Identification, Location and custody, Purchase and finance, Category custom fields (appear after a category is chosen), Photo and documents (drop zone with "browse").
- Sticky footer actions: Cancel, Save and add another, **Save asset**.

## Tabs, views and windows
- none

## Rules shown in this design
- Required fields come from the category's custom fields (Masters).
- Asset ID is generated from the numbering rule (Settings › Numbering) and can't be edited.

## Screenshots
- `screenshots/07-asset-form.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Add asset", "Basic details", "Location and custody", "Purchase and finance", "IT equipment fields", "Photos and documents", "Create several at once", "After saving"
- **Column headers:** —
- **Buttons:** "Save and add another", "Dubai HQ › Tower A › Floor 3 › IT Store ▾", "browse"
- **Field labels:** "Asset name Required", "Asset code", "Category Required", "Sub-category", "Manufacturer", "Model", "Serial number", "Condition", "Location Required Dubai HQ › Tower A › Floor 3 › IT Store ▾", "Custodian", "Status", "Vendor", "PO number", "Purchase date", "Cost (AED)", "GL account", "Warranty until", "Processor", "RAM (GB) Required", "Operating system Required", "How many"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
