# Audit result review

**Sidebar item:** Audits › result · **Module colour:** Green #16A34A · **Design source:** `source/Audit-Result.dc.html`

## Purpose
Review a submitted audit session and approve or reject it.

## Layout
- Header: location name + "Waiting for approval" badge, Export result, Schedule re-audit.
- Summary: big ring (99.7% found) + tiles Expected, Found, Missing (red), Misplaced (amber), Unknown tags (violet).
- Tabs: **Missing 3**, Misplaced 9, Unknown tags 4, Found 1,188. Missing tab: bulk "Action for all" (Mark missing, Re-audit, Add to watchlist), rows with a per-row Decision select, comparison line vs last audit.
- Right: **Review and approve** (counter's note, comment, Reject outline red, **Approve result** green) and **Session** facts (counted by, handheld, times, tag reads, signature).

## Tabs, views and windows
- none

## Rules shown in this design
- Missing items over the 1% tolerance need approval. You can't approve an audit you counted yourself.

## Screenshots
- `screenshots/14-audit-result--tab-found-1-188.png`
- `screenshots/14-audit-result--tab-misplaced-9.png`
- `screenshots/14-audit-result--tab-unknown-tags-4.png`
- `screenshots/14-audit-result.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Floor 2 · Finance Waiting for approval", "Review and approve", "Session"
- **Column headers:** "Asset", "Last seen", "Custodian", "Value", "Decision"
- **Buttons:** "Export result", "Schedule re-audit", "Missing 3", "Misplaced 9", "Unknown tags 4", "Found 1,188", "Mark missing", "Re-audit", "Add to watchlist", "Reject", "Approve result"
- **Field labels:** "Your comment"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
