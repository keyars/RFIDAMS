# Global Search — implementation plan

Status: **built** on 2026-12-06 (steps 1–4 and 6–9). Step 5, the 1,000,000-asset speed run, is **not done**: the machine has 18 GB of free disk. See "As built" at the end. Original text follows. Sources: the top bar ([TopBar.tsx](../../apps/web/src/components/shell/TopBar.tsx)), the list routes in `apps/api/src/routes`, [DATABASE.md](../DATABASE.md) (§21b for the QR and public links), the earlier module plans, and the dev database as of 2026-12-06.

## 1. What search is for

One box at the top of every page that finds anything the person is allowed to see, fast, and takes them straight to it. Four jobs:

1. **Find by what is on the thing.** Asset code, name, serial number, barcode, RFID number (EPC), location code or name, person, handheld, document number.
2. **Jump on a scan.** A USB or Bluetooth scanner "types" a barcode, an RFID number or a QR link into the box and presses Enter. If it matches exactly one thing, open it, with no list to pick from.
3. **Get around.** Typing "settings public" offers *Settings › Public links*; "print" offers *Tags & Printing*. People who know where they want to go skip the menu.
4. **Come back.** Recent searches and recently opened items show when the box is empty.

## 2. Where we are

| Area | Today |
| --- | --- |
| The box | [TopBar.tsx](../../apps/web/src/components/shell/TopBar.tsx) has one text field. Pressing Enter goes to `/assets?q=…`. No suggestions, no results while typing, no keyboard shortcut. The placeholder says "assets by code, name, serial or EPC", so nothing else is searchable from here. |
| Server | **No `/api/search` route.** Each list has its own filter. 10 route files use `ILIKE` on their own columns; the asset list searches 4 columns (code, name, serial, EPC). |
| Other pages | Search boxes exist on Assets, Locations, Masters, Users, Handhelds, Missing, Operations (transfers, check-outs, disposals, maintenance), Print batches and Reports. Only some read `?q=` from the address, so a link into them with a search term is not reliable. |
| Indexes | `pg_trgm` is installed. Trigram indexes exist on `assets` code, name and serial, on `locations.name` and on `activity_log.summary`. **None on EPC or barcode.** Exact lookups use the unique indexes (code, barcode, EPC). |
| Measured on 106,807 assets | name contains: 43 ms · barcode contains: 72 ms · exact code: 88 ms (cold) · **EPC contains: 259 ms** (full scan; about 2.5 s at 10× the data) · the 4-column OR used by the asset list: 5 ms (planner uses the trigram indexes). |
| Scope rules | Row security gives every query the company; branch-limited people also have `scope_paths` (see `withTenantContext`). The top-bar branch is sent by pages as `branch`. Search must follow the same rules (the branch complaint earlier shows people expect this). |
| Permissions | `asset.read`, `location.read`, `master.read`, `user.read`, `device.read`, `tag.read`, `audit.read`, `missing.read`, `operation.read`, `report.read`, `settings.read`, `activity.read` already exist and guard their routes. |
| Codes people type | Asset code `AST-250398`, location code `AUDT-MX9TQ618`, batch `PB-2110`, transfer, check-out, disposal and audit plan codes (all have a `*_code` column), device name and serial, user email, employee code and badge, EPC `E280…`, QR link `…/q/<company>/AST/<code>`, plain `LOC:<code>`. |
| Data sizes | assets 106,807 · asset tags 89,269 · activity log 16,233 · check-outs 5,249 · missing cases 1,357 · employees 390 · devices 314 · users 218 · locations 631 · audit plans 110 · print batches 16 · transfers 8 · disposals 25. Everything except assets and asset tags is small enough to search without special indexes. |

## 3. Scope

| In | Not in |
| --- | --- |
| `GET /api/search` returning grouped results, ranked, scoped by permission, branch and top-bar branch | Searching inside the text of files, photos or notes |
| Dropdown under the top-bar box with live results, keyboard control, highlighting, recent items | Searching the activity log from the box (it has its own page; the box offers a "Search the activity log for …" link) |
| Exact-match jump for scans (barcode, EPC, asset code, serial, QR link, `LOC:` value) | Handheld search (separate API; unchanged) |
| Navigation shortcuts to pages and settings sections the person may open | Natural-language questions ("how many laptops in Dubai?") |
| Full results page `/search?q=…` with a tab per group and paging | Saved searches and alerts |
| Recent searches and recently opened items, per person, private | Typo tolerance beyond one simple fallback (rule 4.4) |
| Every list page honours `?q=` so "See all" links land on a pre-filled page | A separate search engine (Elasticsearch, Meilisearch); Postgres is enough (section 7) |
| Tests, speed check at 10× data, accessibility | |

## 4. Rules

### 4.1 What can be found (groups, in the order shown)

| Group | Matches on | Opens | Needs |
| --- | --- | --- | --- |
| **Assets** | asset code, name, serial number, barcode, current EPC, past EPCs (shown as "was on this asset"), QR value | the asset | `asset.read` |
| **Locations** | code, name, path words | the location | `location.read` |
| **People** | user name, email; employee name, code, badge | Users & Roles / the employee's assets | `user.read` (users) and `master.read` (employees) |
| **Handhelds** | name, serial | the handheld | `device.read` |
| **Records** | transfer, check-out, disposal, audit plan and print batch codes; missing case by asset code | the record | the module's read permission (`operation.read`, `audit.read`, `tag.read`, `missing.read`) |
| **Setup** | categories, manufacturers, models, vendors, tag types, ZPL templates, roles | the master list | `master.read`, `tag.read`, `user.read` |
| **Go to** | page and settings section names plus a few keywords | the page | the page's own permission |

Cost, book value, vendor invoice and other financial fields are **never** searched or shown, whatever the permission. (Serial numbers are searchable only because they are already shown on the asset list.)

### 4.2 Who sees what
- The same rules as the module's own list: company by row security, branch by the person's branches, financial fields never.
- A **branch-limited** person (Branch Manager, Auditor) never gets a result outside their branches, not even the count. A hidden group (no permission) is absent, not empty.
- The **top-bar branch** applies to assets, locations, handhelds and records. People, setup items and "Go to" are company-wide and say so ("All branches") so nobody wonders why they ignore the branch.
- If the chosen branch has no match but other branches do, the box says "No match in Dubai HQ. 4 in other branches" with a button that switches to All branches. It never silently searches other branches.
- Deleted assets and inactive items are found only on an exact match and are badged "Removed" or "Inactive". Disposed assets are found normally, badged "Disposed", and ranked below live ones.

### 4.3 Reading what was typed (done on the server, one place)
- Trim, collapse spaces, cap at 100 characters, minimum 2 characters (1 character only for an exact code).
- `%`, `_` and `\` are escaped, so they are searched as plain characters.
- Case and accents are ignored.
- **A pasted link** `…/q/<company>/AST/<code>` or `…/LOC/<code>` is reduced to its code; so is `LOC:<code>`. The company part must match this company, otherwise "That link is for another company".
- **Scanner extras** (leading or trailing control characters, a prefix such as `]Q1`) are stripped.
- Several words: every word must match somewhere in the same item ("bed dubai" finds beds whose name or place contains both).

### 4.4 Order of results
Within a group, best first:
1. exact code, barcode, EPC or serial,
2. code starts with what was typed,
3. a word of the name starts with it,
4. contains it,
5. only when fewer than 3 results and 4 or more characters were typed: close spellings (trigram similarity ≥ 0.4), shown under "Did you mean".

Ties: live before disposed before removed, then most recently updated. At most 5 per group in the dropdown (25 in total), and each group shows "See all N" with the real count (capped at "1,000+").

### 4.5 The box
- Opens on focus. Empty: recent searches (last 8) and recently opened items (last 8) with a "Clear" button. Typing: results after 200 ms of stillness; older requests are cancelled and a slow answer to an old query is never shown.
- **Enter**: on a highlighted result opens it; with nothing highlighted and one exact match opens that match directly; otherwise opens the results page. **Shift+Enter** always opens the results page. **↑ ↓** move, **Esc** closes and keeps the text, **Tab** leaves.
- **`/`** (when not typing in a field) and **Ctrl/Cmd+K** focus the box from anywhere.
- Matched letters are bold. Each row shows an icon, the main text, a small second line (location, branch, status) and a badge when relevant.
- States: loading (after 300 ms, so quick answers do not flicker), no results (with the branch hint above), error with Retry, offline.
- Works at phone width: the box is full width and the list scrolls inside the screen.
- Accessibility: ARIA combobox and listbox pattern; results announced politely ("12 results"); fully usable without a mouse; passes the same axe check as other pages.

### 4.6 Recent items (privacy)
- Stored per person on the server, so it follows them between computers. Only that person can read it; administrators cannot. Not written to the activity log. Kept 90 days, at most 8 searches and 8 items, "Clear" removes them at once.
- Nothing is stored for a search that returned nothing, or for text that looks like a password or a long token (over 60 characters).

### 4.7 Results page `/search`
Tabs per group with counts (the same numbers as the box); 25 per page; the address holds `q`, `type`, `branch` and `page`, so it can be shared and reloaded; each row has the same open action as in the box. A result list is capped at 200 per group with "Narrow your search to see more". An empty search shows the recent items.

## 5. Interface contract

```
GET /api/search?q=<text>&limit=5&groups=assets,locations,...&branch=<id>
 → { query, normalised, interpreted: null | {kind:'asset'|'location', code, from:'link'|'scan'},
     exact: null | {type, id, label, url},
     groups: [{ key, label, total, capped, items: [{ id, type, title, subtitle, badge, url, matched, rank }] }],
     otherBranches: { key: count } | null }
GET /api/search/page?q=&type=&page=       full list for one group
GET /api/search/recent                    → { searches: [...], items: [...] }
POST /api/search/recent                   body { query } or { type, id, label, url }
DELETE /api/search/recent                 clear
```

- `groups` is filtered by the person's permissions before any query runs.
- `url` is built on the server, so the dropdown, the results page and the recent list always open the same page.
- Errors use the same format as other routes; a 429 says how long to wait.

## 6. Data

New table `app.search_recent (id, company_id, user_id, kind 'search'|'item', query, entity_type, entity_id, label, url, used_at, uses)`, one row per person and thing, row security by company **and** user, no access for administrators, daily job deletes rows older than 90 days. Included in `check:rls`.

New indexes (migration 0052, `CREATE INDEX CONCURRENTLY` is not available inside the migration runner, so they are plain and fast at today's size):
- `assets`: trigram on `barcode_value`, trigram on `current_epc`, and `(company_id, upper(asset_code) text_pattern_ops)` for prefix.
- `asset_tags`: `(company_id, epc)` for "was on this asset".
- `employees`: trigram on name; `(company_id, upper(employee_code))`, badge.
- `users`: trigram on name and email (218 rows; added for growth).
- `devices`: trigram on name and serial.

Nothing is copied into a separate search table: results always come straight from the real rows, so there is nothing to keep in step and nothing stale. If a later volume test shows the multi-word asset search slow, add a generated `search_text` column on `assets` (code, name, serial, barcode, EPC) with one trigram index; that is a contained change.

## 7. How it works

- One request runs one short transaction under the person's own row security, then one query per allowed group (each limited to 5 rows plus a capped count). Group queries run one after another on that one connection, each expected well under 20 ms with the indexes above.
- **Exact check first**: one query looks the typed value up in code, barcode, serial, EPC (assets), location code and the `*_code` columns. This is what makes scanning instant, and it runs before any "contains" query.
- **Counts** use `count(*)` over a `LIMIT 1001` subquery, so a common word does not scan the table.
- **Speed budget** (company with 1,000,000 assets): exact scan answer under 50 ms, typed search under 250 ms at the 95th percentile, nothing slower than 1 s. Measured in build step 5 on a copy of the database filled to 10× (not on the shared dev data).
- A short in-process memory (10 seconds, same as the other summary counts) holds repeated identical requests from the same person, and is dropped on any change, like the existing cache.
- Limits: 20 searches per second per person, 100 characters, 25 results per dropdown. Calls without a session get 401 and do no database work.
- Public pages and links are not searchable by outsiders. Search needs a signed-in session.

## 8. Making the rest work together

So that "See all" and shortcuts land somewhere useful, every list gets the same small contract: it reads `?q=` on load, fills its own search box with it, and filters on the server.

| Page | Check and fix |
| --- | --- |
| Assets | already reads `q`; add barcode and past-EPC matching so it agrees with the box |
| Locations | search is on the loaded tree in the browser; read `?q=`, and open the matching location when the address has a code |
| Users, Handhelds | server filter exists; read `?q=` |
| Operations (transfers, check-outs, disposals, maintenance) | server filter exists; read `?q=` |
| Missing, Print batches, Masters, Reports | read `?q=` where a box exists; add where missing |
| Activity | already reads `q` |

Also: the top bar's placeholder becomes "Search assets, locations, people… (press / )", and the old behaviour (Enter goes to `/assets?q=`) is kept only as the fallback when the server cannot be reached.

## 9. Tests

- **API** (`tests/search.test.ts`): each role sees only the groups it may; a Branch Manager never gets another branch's asset, location or count; top-bar branch narrows and the "other branches" count is right; exact match by code, barcode, EPC, serial, pasted public link, `LOC:` value and scanner junk; ranking order (exact > prefix > word > contains); `%` and `_` typed as text; accents and case; removed and disposed badges; very long text; one character; 429 after the limit; recent items private between two people and cleared on request; financial values never in any response.
- **Speed**: script that fills a scratch copy to 1,000,000 assets and prints the 50th and 95th percentile of 200 mixed searches against the budget in section 7.
- **Browser** (`22-search.spec.ts`): type, see grouped results, highlight, ↑ ↓ Enter, `/` and Ctrl/Cmd+K, scanner simulation (fast typing and Enter opens the asset), switch the top-bar branch and see results change, no-result hint, results page tabs and paging, recent items, phone width, axe.
- Existing specs that type into the box (`04-assets` and any that use it) keep passing.

## 10. Build order

1. **Migration 0052**: indexes and `search_recent`; extend `check:rls`.
2. **Query reader and exact check** (`lib/search.ts`): normalising, link and scan parsing, exact lookup, ranking, escaping. Unit tests for the reader.
3. **Group queries and `/api/search`** with permissions, branch scope, counts, other-branch hint; API tests.
4. **Recent items** (routes, daily clean-up, tests).
5. **Speed check at 10×** on a scratch database; fix indexes or add `search_text` if the budget is missed.
6. **Dropdown** in the top bar (combobox, keyboard, states, highlighting, shortcuts, recent), replacing the old Enter behaviour.
7. **Results page** `/search` with tabs and paging.
8. **List pages read `?q=`** (section 8) and the "Go to" shortcuts.
9. **Browser specs, accessibility, phone width**; docs (DATABASE.md, this plan marked built with what differed).

## 11. Decisions I recommend (change any before building)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Should search follow the top-bar branch? | **Yes**, with the "N in other branches" hint. It matches how every other page now behaves. |
| 2 | Show recent searches on the server or in the browser? | **Server**, private, 90 days, so they follow the person to another computer. A browser-only list is simpler but is lost on a new computer. |
| 3 | Include past EPCs (tags that were replaced)? | **Yes**, shown as "was on …". Finding a scrapped label on the floor is a real use. |
| 4 | Open directly on a single exact scan? | **Yes**, only when exactly one thing matches exactly. Two matches show the list. |
| 5 | Search the activity log from the box? | **No** results inside the box; offer a "Search the activity log for …" link for people with `activity.read`. The log can be huge and has its own filters. |
| 6 | Separate search engine? | **No.** Postgres with trigram indexes meets the budget; add `search_text` first if it does not. Revisit above about 5,000,000 assets. |
| 7 | Typo tolerance? | **Small**: one "Did you mean" fallback (rule 4.4). Full fuzzy search is not worth the noise on codes. |
| 8 | Search in other languages or scripts? | Not now; the company language is English only (Settings). The reader is built so a language can be added in one place. |

## 12. Risks and limits

- **Contains search on EPC and barcode** needs the new trigram indexes; without them the EPC search is a full scan (259 ms now, seconds at 10×). The exact check does not depend on them.
- **Multi-word asset search** matches words against asset columns and, in a second step, location and category names. A word that is only in a note, custom field or manufacturer is not found; that is by design and listed under "Not in".
- **Counts are capped** at 1,000, so a very common word shows "1,000+", not an exact number.
- **Recent items are private by design**; that also means an administrator cannot recover someone's history.
- **Scanners differ.** Some add a prefix or send the code in pieces; the reader handles the common ones and the browser test simulates fast typing, but only a real scanner proves it. Bring the Chainway handheld's keyboard mode and one USB scanner to the final check.
- **Public links** change what a QR holds. A pasted link from a company with another public address still resolves, because only the `/q/<company>/<kind>/<code>` tail is read.


## As built (differences from the plan)

- The top-bar list, the `/search` page, `?q=` on Masters, Operations tabs and the missing-assets workbench, and the browser spec `22-search.spec.ts` (11 tests, including the phone width and the accessibility check) are done. Search API tests: 10.
- Only the **first three words** are matched for assets.
- The old list search of Assets (`/api/assets?q=`) now also matches the printed barcode and treats `%` and `_` as plain characters. It still reads the table without the trigram indexes under row security, so it is slower than the top-bar search on very large data.
- Audit plans have no search box, so a plan result opens the Plans tab, not a filtered one.
- Screen readers: the list is a single listbox of options; each group's "See all" is itself an option so it can be reached with the arrow keys. The scrollable panel takes a tab stop (an accessibility rule).
- Not tested with a real scanner or a phone camera. Dev server only listens on localhost.
