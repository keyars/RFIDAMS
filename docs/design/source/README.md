# Design source files (reference only)

These are the original design files of the approved admin panel, one per page (`*.dc.html`), plus `canvas.json` (the board layout). They are **not** React code and must **not** be shipped or imported into the app.

Use them to look up exact values. Each file has:
- Markup with **inline styles**: exact paddings, sizes, colours, radii and font settings for every element.
- `{{name}}` holes, `<sc-for list=… as=…>` (repeat) and `<sc-if value=…>` (show when true). Read these as "this part repeats" or "this part is conditional".
- A `class Component extends DCLogic { renderVals() { … } }` script at the bottom. It holds the **sample data** and the strings for tabs, statuses and windows, plus `var M = {…}` (module colours and icon paths) and `var LINKS = {…}` (sidebar targets).

| File | Page |
|---|---|
| `Main.dc.html` | Theme foundations (palette, type, components) |
| `Login.dc.html`, `Login-MFA-Setup.dc.html` | Sign in, first-time two-step setup |
| `Dashboard-A.dc.html`, `Dashboard-Customize.dc.html` | Dashboard (approved option A), Customize widgets drawer |
| `Assets.dc.html`, `Asset-Detail.dc.html`, `Asset-Form.dc.html`, `Asset-Import.dc.html` | Asset register, record, add/edit, import |
| `Locations.dc.html`, `Masters.dc.html` | Locations, Masters |
| `Tags-Print.dc.html`, `Tags-Templates.dc.html` | Print tags (ZPL), template manager |
| `Audits.dc.html`, `Audit-Result.dc.html` | Audits, audit result review |
| `Missing.dc.html`, `Operations.dc.html`, `Reports.dc.html` | Missing, Operations, Reports |
| `Devices.dc.html`, `Users.dc.html`, `Settings.dc.html`, `Activity.dc.html` | Devices, Users & Roles, Settings, Activity log |

Some window markup lives near the end of each file, inside `<sc-if value="{{anyModal}}">`.
