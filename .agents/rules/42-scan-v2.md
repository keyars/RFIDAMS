# Rule: Scan module v2

Applies to all work on scanning, auditing, tag assigning and verifying in the handheld app.

1. **Source of truth.** Behaviour follows `docs/mobile/scan-v2/SCAN_V2_PROCESS.md`. Build order, data, API and screen details follow `docs/mobile/scan-v2/SCAN_V2_IMPLEMENTATION_PLAN.md`. Where they differ from `docs/mobile/MOBILE_APP.md`, the Scan v2 files win.
2. **Look before building.** Open the screen's screenshot in `docs/mobile/scan-v2/screenshots/` and match it: layout, text, colours and states. Use `source/*.dc.html` only to look up exact values; never import or ship them.
3. **Every scan starts with a choice.** Audit and Assign need a location (list, search or QR only). Verify needs none.
4. **Never a list of thousands.** Lists are grouped by sub-location with counts, load at most 500 rows, and search on the handheld's local data. Tags are never picked from a long list.
5. **Exact tag identity first.** When a tag label carries a QR or barcode, scanning it is preferred to reading the nearest tag by RFID. The RFID nearest read must respect the signal margin.
6. **Audit integrity.** Only tagged assets count as expected. Untagged assets, misplaced and unknown tags need a decision before submit. Weak reads and old tags never block submit.
7. **One active tag per asset, one asset per tag.** Moving a tag between assets needs a second confirm. Conflicts from offline handhelds go to Sync conflicts.
8. **Offline first.** Every action saves locally and adds an outbox item in one transaction.
9. **IDs.** Use SV-xx in route names, file names and commit messages, e.g. `SV-03 audit: weak-read folding`.
10. **Done means tested on the handheld.** A step is done only when its checks in §10 pass on a real C72.
