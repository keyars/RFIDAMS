# Mobile app: M4 Inventory implementation plan

Status: **built (server, data layer, I-01 to I-09, outbox); logic and API tested; screens not yet compared with the designs or tapped through on the simulator**. Date: 2026-12-07.
Source of truth: [MOBILE_APP.md](../mobile/MOBILE_APP.md) (§5.5 route map, §7 local data and sync, §10 M4, §11 API), the nine designs `I01` to `I09` in `docs/mobile/screenshots/` and `docs/mobile/source/`, and the finished M3 work ([mobile_m3_dashboard_plan.md](mobile_m3_dashboard_plan.md)). Overall plan: [mobile_implementation_plan.md](mobile_implementation_plan.md).

M4 needs **no scanner** to build or test. Every action that would scan, locate or write a tag shows "No scanner integrated" on iOS, as everywhere else. Those actions are **built and wired, but only checked for real on the Chainway handheld**, and are marked "Built, not device-tested" until then.

## 1. What M4 is

The place where a person finds an asset and acts on it, offline. Nine screens, one local database, a few small server additions.

| ID | Screen | Design | What the person does |
| --- | --- | --- | --- |
| I-01 | Inventory home | I01 | Search, pick a way in (By location, By category, All assets), see what is on the handheld, reopen recent items |
| I-02 | Locations | I02 | Walk the location tree, see counts and coverage, keep a location offline |
| I-03 | Location | I03 | See one location: numbers, audit shortcuts, tabs Assets / Inside / Audits / Info |
| I-04 | Categories | I04 | See categories and sub-categories with counts and tagged % |
| I-05 | Asset list | I05 | Any scope (location, category, sub-category, all, search result) with filter, sort, group |
| I-06 | Search | I06 | Type or scan; code, name, serial, custodian, EPC; recent searches |
| I-07 | Filter | I07 | Bottom sheet: status, tag state, custodian, last seen, last audited, condition; live count |
| I-08 | Asset | I08 | Everything about one asset in 6 tabs, plus 5 actions |
| I-09 | Report an issue | I09 | Type, photos, note; saved offline and sent at the next sync |

## 2. Rules for the whole module

1. **Everything dynamic.** Counts, names, status lists, condition lists, issue types, currency, date format, time zone, tagged %, "as of" times: all from local data or the server. No hardcoded asset, location, category or label. The design's sample text ("Dubai HQ", "4,272") is never copied.
2. **Local first.** Every list reads the encrypted local database. The server is asked only for what the handheld cannot hold (search outside the downloaded locations, asset history, files, server counts). Offline shows the saved copy with its "as of" time; it never shows an error where saved data exists.
3. **Permissions.** Read from the person's permission list returned by `sync/settings`. Money is hidden without `asset.view_financial`. Actions are hidden or disabled with a reason when the person lacks the permission or the handheld is not allowed (Move needs a scanner role, Check out needs custody rights; exact permission names confirmed in step 1).
4. **No crash is acceptable.** Every screen sits inside an error boundary with a "Try again" state; every JSON read from the local database is parsed safely; every list handles 0, 1, 1,000 and 20,000 rows; every nullable field has a defined display (shown as "—", never "undefined", "NaN" or "null"); numbers from the server (Postgres numeric arrives as text) are converted once, at one place.
5. **Design match.** Each screen is compared with its PNG and `.dc.html` before it is called done, with a written list of deviations (standing rule).
6. **Honest labels.** "Built, not device-tested" for everything that needs the scanner, the camera on a real handheld, or push.

## 3. Screen by screen: contents, data and actions

### I-01 Inventory home
- **Header and banners:** the shell (title "Inventory", branch picker, sync, bell, avatar, reader banner). Already built.
- **Search bar:** tap opens I-06 with the keyboard up; the yellow **Scan** button opens I-06 in scan mode (iOS: alert).
- **Three entry cards:** *By location* (subtitle: the branch's own level names, e.g. "Branch › building › floor › room", taken from the real tree depth), *By category* ("N categories · M sub-categories", counted from local masters), *All assets* ("N on this handheld · search reaches the rest when online" only when online; offline: "N on this handheld").
- **Offline strip:** "Offline: N task locations, M assets · updated HH:MM" from `offline_packages` (local) and the last assets pull time; **Add** opens I-02 in "keep offline" mode. Shows "Nothing downloaded yet" and a progress state during the first download.
- **Recently viewed:** the last 10 assets opened in I-08 (local table `recent_assets`), code, name, location; tap opens I-08; "Clear" action. Empty state when none.
- **States:** first download running, offline, branch with no assets, no permission to see assets.

### I-02 Locations
- **Branch chip** then the **tree level by level** (Buildings, then Floors, Rooms, Racks as they exist): rows show name, asset count (rolled up from the subtree), coverage bar and text ("91% covered · Last full audit 2 days ago" / "Overdue by 3 days" / "Never audited"), and the download control.
- **Download control** (right side): ✓ = on this handheld, ↓ = tap to download, spinner while downloading, lock-style ✓ for a location kept by a task (cannot be removed; says why). Tap on ✓ for a manual one asks "Remove from this handheld?" Tapping the row opens I-03 (or the next level when it has children and no assets of its own: see section 5.4).
- **Footer legend** as designed.
- **Data:** local `locations` (path, parent, counts), coverage from the cached server `dashboard/coverage` (already built for D-03), counts from local `assets` when downloaded else the server's `expected_asset_count`.
- **Actions:** Download / Remove this location (`POST sync/packages`), then a targeted pull of that location's assets with progress; storage size shown; refuses with a clear message if the handheld's offline limit is reached (limit from server settings if one exists; confirmed in step 1).

### I-03 Location
- **Title and path** (breadcrumb from `locations.path`, wraps, never clipped).
- **Three tiles:** assets (in this subtree), today's audit % (from the active audit task for this location, if any), missing (count of missing cases whose home location is here).
- **Primary button:** "Continue audit here · N%" when an in-progress task exists, "Start audit here" when a task is assigned, hidden when none is assigned (never offered when not allowed). Opens SC-01 with the task (iOS: alert).
- **Secondary:** "Find missing (N)" (opens SC-08 with this location's missing list), "Scan location tag" (opens the location-tag scan; iOS: alert).
- **Tabs:** *Assets* (first rows of this location with status badges, "See all N assets" → I-05 scoped to the location), *Inside* (child locations, each tappable), *Audits* (last audits at this location: date, who, found %, result; from the server, cached; offline shows the saved ones), *Info* (code, type, full path, parent, expected count, next audit due, last audited, custodian/owner if the model has one).
- **Badges** per asset: only those the data supports (section 5.3).

### I-04 Categories
- **Category cards** with icon colour, name, count, tagged % bar, "N sub-categories"; tap the card expands the sub-categories inline (as designed, one open at a time); a sub-category row shows its count and opens I-05 scoped to it. A category header has "See all" → I-05 scoped to the category.
- **Data:** local masters plus counts and tagged % computed from local assets ("In my task locations · tagged % shown", as the subtitle says: wording follows what is really counted: downloaded assets).
- **Edge cases:** category with 0 assets (shown dimmed with 0), sub-category without a category, 100+ categories (list is virtualised).

### I-05 Asset list
- **Scope** from navigation params: `{kind: 'all'|'location'|'category'|'subCategory'|'search'|'missingAt'|…, id, query}`; title and subtitle are built from the scope (e.g. "Laptops", "IT equipment › Laptops · Floor 3 · 412 assets").
- **Controls row:** Filter (with active count), Sort (Last seen, Code, Name, Location, Value only if money allowed), Group (None, Location, Category, Status, Custodian), removable filter chips, "N shown".
- **Rows:** code, name, second line (location · custodian or the group's context), status badge, tag badge (RFID / RFID + QR / Tag weak / Not tagged). Row height fixed so scrolling is cheap.
- **Behaviour:** paged SQL (page of 100 rows, next page on scroll) and a virtualised list; sticky group headers with counts ("CABINET 1 · 214"); pull to refresh runs a branch sync; scroll position kept when returning from I-08.
- **Performance target:** 1,000-row room list scrolls without dropped frames; 20,000-row "All assets" opens in under 300 ms and filters in under 300 ms (measured, section 9).

### I-06 Search
- **Input** with clear (×) and **Scan** (RFID or barcode; iOS: alert). Debounced 150 ms; the result list updates as the person types.
- **What is searched, locally:** asset code, name, serial number, barcode, QR value, custodian name, EPC (exact or prefix, from `asset_tags` including replaced tags with "old tag" note). Ranking: exact code/EPC first, then prefix, then contains; "matched name / matched serial 74…" explains why it matched.
- **Online extension:** when online, the same query is sent to the server (`GET assets/search`) so results from locations not downloaded also appear, marked "Not on this handheld". Offline strip tells which of the two applies ("Offline data" / "Offline and online").
- **Recent searches** (last 8, local, clearable) shown when the box is empty.
- **Result tap** opens I-08. A result not on this handheld opens I-08 in "online only" mode (fetches the detail; offline it says "Download this location to open it offline").
- **Edge cases:** no result (suggest clearing filters, shows what was searched), very long query, special characters (`%`, `_` escaped in LIKE), 1,000+ matches (shows first 100 with "refine your search").

### I-07 Filter (bottom sheet)
- **Groups, all from data:** Status and Condition from `lookup_values` (never a fixed list); Tag state (Tagged / Not tagged / Tag weak) from the tag-state enum; Custodian (Has a custodian / Pool), Last seen (Today / 7 days / 30 days / Over 30 days), Last audited (This week / This month / Overdue; "Overdue" uses the location's `next_audit_due`), and sub-category / location when the scope allows.
- **Button** "Show N assets" shows the **live count** (query runs as chips change, debounced), "Clear all", close (×). The button reads "Show 0 assets" and is disabled when empty, with the hint "No asset matches. Clear a filter."
- **Persistence:** filters belong to the list they were set on; they are kept while the list is open, and cleared when the person leaves the scope.
- Fix of a design typo: the design shows "Show412assets"; the app shows "Show 412 assets".

### I-08 Asset
- **Header card:** image (primary photo if downloaded, else the category icon), status chip ("Found today 10:42" / "Missing since …" / "Last seen …"), full location path, custodian · status · condition.
- **Five action buttons:** *Locate* (SC-08 finder with this asset's EPC; needs a tag), *Replace tag* (TA-06; needs a tag and the permission), *Move* (MV-01), *Check out* (CO-01; becomes *Check in* when already checked out), *Report issue* (I-09). Each is disabled with a reason chip when not allowed ("No tag on this asset", "Already checked out", "No permission"). Scanner-needing actions show the iOS alert. Until the target screen is built (M2, M5, M6) the button opens its placeholder route with the asset in the params, so nothing is a dead end.
- **Six tabs:**
  - *Overview:* make/model, serial, category › sub-category, status, condition, bought date, warranty end, cost centre, vendor, PO / invoice number, description, custom fields (labels from the company's field definitions), money rows only with permission.
  - *Tag:* current EPC, tag type, state, bound date, bind method, tag history including replaced tags.
  - *Custody:* current custodian (name, code), check-out status, due date, history of custodians.
  - *History:* the `asset_history` events (moved, audited found / missing / misplaced, tag events, check-outs, maintenance, issues), newest first, paged, with actor and time.
  - *Audits:* last audits that included the asset: date, location, result.
  - *Files:* photos and documents (view only): thumbnails, document kind, valid-until; opening a file downloads it on demand.
- **Data sources:** Overview, Tag and Custody come from the local row (extended, section 4). History, Audits, Files come from `GET assets/:id/detail` and are **cached per asset for the last 50 viewed** so they work offline for those; for others the tab says "Open this asset once while online to keep its history here." (never blank, never an error).
- **Always:** the asset opens in under 150 ms from a local row; the server detail loads in the background and fills in without layout jumps.

### I-09 Report an issue
- **What is wrong:** the types from the server enum (`damaged`, `wrong_location`, `label_missing`, `tag_damaged`, `other`) with display names from the lookup list; one required choice.
- **Photos (up to 3):** camera or library; thumbnails with remove; compressed before saving (max 1600 px, quality 0.7); stored in the app's private folder, deleted after the upload succeeds.
- **Note** (required for "Other", optional otherwise, max length from the server), "Works offline" strip as designed.
- **Submit:** writes an `issue_report` row to the outbox with a client-generated id, closes with a confirmation toast, the asset's History shows "Issue reported (waiting to send)". Upload happens at the next sync (photos first, then the report); the server creates `asset_issues` and an `asset_history` event `issue_reported`; retries are safe because the client id is unique.
- **Edge cases:** double tap on Submit (blocked), leaving with unsaved text (asks), photo permission refused (explains and offers Settings), upload fails (stays queued with the reason in SY-02), asset removed on the server meanwhile (clear message).

## 4. Data: what the handheld stores and what changes

### 4.1 Local database (migration 2, additive)
| Change | Why |
| --- | --- |
| `assets`: new indexed columns `tag_state`, `custodian_employee_id`, `sub_category_id`, `serial_number`, `condition`, `last_seen_at`, `last_seen_location_id`, `location_path`, and a lower-case `search_text` (code, name, serial, barcode, QR, custodian name) | Filters, sort, group and search run in SQL on 20,000 rows |
| `asset_tags`: keep `state`, `epc`, `bound_at`, `bind_method`, `tag_type_id` in `data` | Tag tab, EPC search incl. replaced tags |
| New `asset_details (asset_id, fetched_at, json)` | Cache of history, audits and files for the last 50 viewed assets |
| New `recent_assets (asset_id, viewed_at)` and `recent_searches (query, searched_at)` | I-01 and I-06 |
| New `offline_locations (location_id, reason, asset_count, downloaded_at)` | ✓ / ↓ state, sizes, "updated HH:MM" |
| `outbox` already exists | `issue_report` kind added |
| Migration forces one re-download of assets (cursor reset) so the new columns fill | Done automatically after update, with progress |

### 4.2 Server additions (all under `/api/handheld`, signed, tenant-scoped, with tests)
| Route | Purpose |
| --- | --- |
| `sync/assets` (extend) | Also send tag_state, sub_category_id, condition, last_seen_*, make/model names, purchase date, warranty end, cost centre name, vendor, custom fields; book value and cost only with `asset.view_financial` |
| `GET inventory/locations` | Per location: subtree asset count, tagged %, coverage state, last audit, next due, downloaded flag, size (server truth for what is not downloaded) |
| `GET inventory/categories` | Per category and sub-category: counts and tagged % (branch-wide, not just downloaded) |
| `GET assets/search?q=&branch=&limit=` | Online search beyond the downloaded locations; same ranking rules as local |
| `GET assets/:id/detail` | History (paged), last audits, photos, documents, custody history, tag history, checkout state |
| `GET assets/:id/files/:fileId` | Streams a photo or document (virus status `clean` only) |
| `POST sync/packages` (exists) | Add or remove a manual location; response lists package locations and sizes |
| `GET issue-types` | The issue types with display names (from the lookup list, so the app has no fixed list) |
| `POST files` | Upload one photo (multipart, size and type limits, virus scan queued, returns file id); idempotent by client id |
| `POST asset-issues` | Create an issue with `client_ref` (unique, safe to retry), up to 3 `photo_file_ids`, writes `asset_history` |

### 4.3 Mobile code layout
`src/inventory/` (pure model and SQL: `scope.ts`, `filters.ts`, `search.ts`, `badges.ts`, `tree.ts`, `format.ts`, `queries.ts`), `src/screens/inventory/` (I01 to I09 and shared parts), a list component with fixed-height rows, `src/outbox/` (queue, sender, photo handling). Navigation: scopes travel as route params; I-07 is a sheet over I-05.

## 5. Decisions the plan makes (change any you disagree with)

1. **List virtualisation.** FlashList is not installed. Install `@shopify/flash-list` (pure JS on the new architecture, no native rebuild needed) and use fixed-height rows with SQL paging.
2. **Search without a server for downloaded assets;** the server adds only what is not downloaded.
3. **Badges come only from data we have.** "Found today" = `last_audited_at` is today in the company time zone; "Missing" = `missing_since` is set (text: "Missing N days"); "Misplaced here" = `last_seen_location_id` differs from the home location and the last sighting is newer than the last audit; "Not yet today" appears only in a location with an audit task in progress today and no audit today; "Seen N days ago" from `last_seen_at`. **Not in the data:** "Missing 2 audits" (needs the missed-audit count). I will use "Missing N days" unless you want the server to add a missed-audit count. Declared deviation.
4. **Tree navigation.** A location with children opens its children (I-02 next level); a location with assets opens I-03; a location with both opens I-03 with the *Inside* tab. Breadcrumb always on top.
5. **Offline limit.** If the server has no offline-size setting, no limit is enforced, but the size and count are shown before and after a download. I will check the settings first (step 1).
6. **Photos need one native module** (`expo-image-picker`; `expo-image-manipulator` for compression). Adding them means one iOS and one Android rebuild. On the iOS simulator the camera does not exist: library only; camera is device-tested later.
7. **Action targets that do not exist yet** (Locate SC-08, Replace tag TA-06, Move MV-01, Check out CO-01, Scan location tag, Start audit SC-01) open the existing placeholder routes with the asset or location in the params, and show the iOS "No scanner integrated" alert when they need the scanner. They are wired for real when M2, M5, M6 are built.
8. **The first writer to the outbox is I-09,** so the outbox sender (retry, backoff, per-item result, photo-then-report order, "Waiting N" count in the shell) is built here in its smallest correct form; SY-02 screens come with M9.

## 6. Build steps (in order, each ends with tests green and a simulator check)

1. **Confirm facts** (read, no code): permission names for each action, offline-size setting, how `clean`-scanned files are served, whether `missing_cases` can carry a missed-audit count, lookup list names for status, condition and issue types. Write them into this plan.
2. **Server: extend `sync/assets`** and add `inventory/locations`, `inventory/categories`, `assets/search`, `assets/:id/detail`, file streaming, `issue-types`; API tests.
3. **Server: `POST files` and `POST asset-issues`** with idempotency, limits, history event; API tests.
4. **App data layer:** migration 2, sync column mapping, `search_text` builder, re-download on upgrade, tree and count queries, filter/sort/group SQL builders, badge rules, recent tables; unit tests on a real in-memory SQLite with a generated 20,000-asset set.
5. **I-01** and shared parts (list row, badge, tile, scope title), recent views.
6. **I-02 and I-03** including Download/Remove location (`sync/packages`, targeted pull, sizes).
7. **I-04** and **I-05** with paging, group headers, filter chips, sort, group.
8. **I-06** and **I-07** (search ranking, recent searches, live filter count).
9. **I-08** all six tabs, the detail cache, the five actions with their disabled reasons.
10. **I-09** with photos, outbox, sender, upload, toast, history marker; offline and retry tests.
11. **Hardening pass:** error boundary on every screen, empty/offline/permission/large-text/high-contrast states, rotation-safe, memory check on a 20,000-row list, no console errors.
12. **Design comparison** of every screen with its PNG and source, written deviation list, fixes.
13. **Docs and report:** `docs/HANDHELD-API.md` additions, this plan's status, a test report in the final message.

## 7. Offline and sync rules for M4
- Opening any screen never waits on the network. Network results fill in after.
- "Updated HH:MM" always means the last successful pull of that data.
- Reports and issues made offline are never lost: they sit in the outbox across app restarts, lock, and wipe warnings (a wipe warns first if the outbox is not empty, as the pack requires).
- A removed asset (tombstone) disappears from lists on the next pull and, if open, I-08 says "This asset was removed on the server" with a Back button.
- A branch change purges M4 data except the outbox (already how the engine works).

## 8. Security and privacy
- Money fields never reach the handheld without `asset.view_financial` (server omits them), and the app also hides them.
- Photos live in the app's private storage, are removed after upload, and are wiped with the device wipe.
- No asset data in logs; the search text is part of the encrypted database.
- File downloads go through the signed route and are served only when the file's virus status is `clean`.

## 9. Test plan (what "tested, no crashes, no bugs" means here)

**Automated, run on every change**
| Layer | What is tested |
| --- | --- |
| API (vitest, real Postgres) | Every new route: tenant isolation, branch scope, permission and money redaction, paging, search ranking, escaping of `%` `_`, issue idempotency (same `client_ref` twice = one row), limit of 3 photos, file type and size limits, detail for a removed asset, 401/403/404/400 shapes |
| Mobile logic (vitest, real in-memory SQLite) | Migration 2 on a database that has M3 data; filter/sort/group SQL against a generated 20,000-asset set with edge rows (null location, null category, unicode names, very long names, 0-asset locations, 8-level depth); search ranking; badge rules for every status; tree roll-up counts equal a direct count; coverage text for never/on time/overdue; recent lists capped; outbox retry and ordering; number conversion (text decimals) |
| Type and lint | `tsc --noEmit` clean in `apps/mobile` and `apps/api`; no `any` in new code beyond the existing parse boundary |
| Contract | The app's expectation of each server response is checked against the API's real response shape in one test, so the two cannot drift |

**In the simulator (I send you screenshots, you tap, as agreed)**
Every screen against its design with a deviation list; each state: loading, empty, offline, permission-limited, error with retry, very long names, extra-large text, high contrast; rotate-safe; background and foreground during a download; kill and reopen during a download (resumes); airplane mode while on every screen (no error screen, saved data shown); report an issue offline then go online (uploads once).

**Performance checks (logged numbers, not guesses)**
1,000-row list: no dropped frames while flinging; 20,000-row All assets opens < 300 ms; filter change < 300 ms; search keystroke to results < 150 ms; I-08 opens < 150 ms; memory stays flat after scrolling the whole list twice.

**Crash safety checks**
Corrupt JSON in a local row, asset with every optional field null, location with a missing parent, category deleted while viewing, asset opened after being removed, double taps on every button, back during a download, 3 photos of 12 MB each, and a server answering 500, 429, 401 (device wiped) and a timeout on each new route. None may produce a red screen; each shows a defined message.

**On the real handheld later (marked Built, not device-tested until then)**
Scan to search (RFID and barcode), Locate, Replace tag, Scan location tag, camera photos, trigger inside I-06.

## 10. Known gaps and deviations to expect (declared now, not hidden later)
- "Missing 2 audits" in I-05 becomes "Missing N days" unless the server adds a count (decision 3).
- Locate, Replace tag, Move, Check out, Start audit, Find missing open placeholders or the iOS "No scanner integrated" alert until M2, M5 and M6 exist.
- Camera capture cannot be tested on the iOS simulator.
- Server layout sync back to the handheld for the Dashboard (open item from M3) is not part of M4.
- Asset History for assets never opened online is not available offline (by design: size).

## 11. Effort and order
Server steps 2 to 3: about a quarter of the work. App data layer and screens I-01 to I-08: about half. I-09 with outbox and photos: about a sixth. Hardening, design comparison and the test report: the rest. Each step is reported with test counts and screenshots before the next starts.

## 12. Questions for you

1. **Photos.** OK to install `expo-image-picker` and `expo-image-manipulator` (one rebuild of the iOS app, one later for Android)?
2. **"Missing 2 audits".** Show "Missing N days" (no server change), or add a missed-audit count on the server?
3. **Which actions may a person see?** Recommended: show all five, disabled with a reason when not permitted, instead of hiding them, so people know the action exists. OK?
4. **Online search** results from locations not on the handheld: allow opening them (detail fetched online) as planned?
5. **Offline limit.** If the server has no size setting, no limit is enforced and sizes are only shown. OK?

My recommendation for all five: as written above. Say "go" and I start with step 1.
