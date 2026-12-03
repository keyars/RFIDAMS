# Interaction patterns

These rules apply on every page. They come from the approved screens; each line names where it is shown.

## Windows and confirmations
- **Open a window** for a short task that changes data (invite, move, schedule, write-off, wipe). Use a **full page** for long forms (Add asset, Import, Role editor, Print tags).
- **The confirm button names the action and its scale**, for example "Move with 54,612 assets", "Generate 380 labels (.zpl)", "Import 12,289 assets".
- **Typed confirmation** for moves that touch many records: type the location code (Locations › Move to…).
- **Two people for risky actions:** write-offs (requester → Branch Manager → Finance), handheld wipe, backup restore (two Company Admins). Nobody approves their own request (Audit result, Missing, Role editor note).
- **A reason is required, and it is logged**: disable/wipe a handheld, deactivate a user, write-off.
- **Warnings say what is blocked and why**: "1 audit is in progress on this floor… The move waits until it's submitted."
- **Destructive windows** use a red icon tile and a red confirm button, and list what is kept and what is lost (Disable keeps 312 unsynced scans; Wipe loses them).

## Background jobs
Imports, exports, large prints, moves and app rollouts run in the background.
- The top bar's jobs button shows progress.
- Exports appear in Reports › Exports with Running (progress bar), Ready (Download) or Expired.
- Download links expire after **5 minutes**. Export files are kept **7 days**. Every download is logged.

## Exports and spreadsheets
- Formats: Excel, PDF and CSV. The activity log can also export JSON with chain proof.
- **CSV and Excel injection:** cells starting with `=`, `+`, `-` or `@` are stored and exported as plain text (Import "Rows that need attention", Reports › Export note).
- Scheduled report emails carry a **sign-in link, never the file**. Each recipient sees only their own branches.

## ZPL safety (Tags)
- Every placeholder sits in an `^FH` escaped field.
- `{{epc}}` only appears in `^RFW`.
- Only allowed ZPL commands are accepted. Commands that change printer settings or store files (`^JU`, `~JR`, `^DF`…) are rejected on save.
- Templates are versioned, and reprints use the version they were first printed with.

## Data rules shown in the UI
- Records that are in use are **deactivated, never deleted** (Masters: "Used by 386,200 assets, so it can be deactivated but never deleted").
- Asset IDs and EPCs never change once issued (Settings › Numbering).
- Moving a location keeps codes, tags and history (Locations › Move).
- Branch access is enforced by the database, not just hidden on screen (Users › Role and access note).
- Audit tolerance: below 98% found, the result is flagged for review. An asset is marked missing after 2 audits in a row (Settings › Audit rules).

## Lists at scale
- Server-side pagination (50 per page), sorting and filtering.
- "Select all N matching" applies a bulk action to the whole filtered set as a background job.
- Saved views appear as tabs (Assets: All, Untagged, Missing, Checked out, Added this week, + Save view).
- Counts in tabs and badges come from the server; format them with thousands separators.

## Formats
- **Numbers:** `1,248,560`. **Percent:** `86%` or `99.7%`.
- **Money:** `AED 5,850.00` in tables and records; short form `AED 2.1M` on KPI cards.
- **Dates:** `3 Dec 2026` or `Thu 3 Dec`. **Relative time:** "Now", "6 min ago", "Yesterday 18:20". **Time:** 24-hour.
- **Time zone:** the company time zone from Settings (sample: Asia/Dubai).
- **Location paths:** `Dubai HQ › Floor 3 › IT Store`. Use `›` between levels and `·` between facts.

## States
- Tables: skeleton rows while loading; an empty state with one action; an error box with Retry.
- Buttons: disabled while saving, label becomes "Saving…".
- **Two-step login:** show the error under the field, and lock out after the configured number of attempts.
- **Live items** (scan sessions, watchlist hits, handheld status) refresh automatically and carry a green "Live" dot.

## Accessibility
- Colour is never the only signal: every badge has text, and every chart has a legend and an `aria-label`.
- Contrast: text on tints uses the module **text** colour (all pass WCAG AA).
- Keyboard: tabs use arrow keys, windows trap focus and close with Esc, and every icon button has an `aria-label`.
- Tables use `<th>` headers. A clickable row also has a real link or button in its first cell.
