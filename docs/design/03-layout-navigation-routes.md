# Layout, navigation and routes

## Shell
- Every signed-in page = sidebar + top bar + `<main>` (padding `24px 32px 40px`, max-width 1440 px, vertical gap 16 px). Spec: `02-components.md` §1–2.
- Sign-in pages (Login, two-step setup) have **no** sidebar: a split screen with a navy brand panel on the left and the form card centred on the right.
- **Target width:** the design is drawn at 1440 px. It must work from 1280 px up without horizontal page scroll (tables scroll inside their card). Below 1024 px the sidebar collapses to icons only. Phones are out of scope for the admin.

## Sidebar order (fixed)
| Group | Item | Module colour | Route |
|---|---|---|---|
| Overview | Dashboard | Cobalt | `/` |
| Register | Assets | Sky `#0284C7` | `/assets` |
| | Locations | Teal `#0D9488` | `/locations` |
| | Masters | Amber `#CA8A04` | `/masters` |
| RFID | Tags & Printing | Violet `#7C3AED` | `/tags` |
| | Audits | Green `#16A34A` | `/audits` |
| | Missing (red count badge) | Red `#DC2626` | `/missing` |
| Operations | Operations | Orange `#EA580C` | `/operations` |
| | Reports | Pink `#DB2777` | `/reports` |
| Administration | Devices | Indigo `#4338CA` | `/devices` |
| | Users & Roles | Purple `#A21CAF` | `/users` |
| | Settings | Slate `#475569` | `/settings` |
| | Activity log | Dark slate `#334155` | `/activity` |

Items the signed-in role can't use are **hidden**, not disabled. The server enforces access anyway.

## Page map and suggested routes
Each row is a screen in `screenshots/`. Tabs and sub-views are URL-addressable so links can be shared, and so the back button works.

| Page | Route | Tabs / views | Windows | Spec |
|---|---|---|---|---|
| Sign in | `/login` | sign in → two-step code; forgot password; error state | — | `pages/01-login.md` |
| First-time two-step setup | `/login/setup-2fa` | QR + code → recovery codes | — | `pages/02-login-mfa-setup.md` |
| Dashboard | `/` | — | Customize widgets drawer | `pages/03-dashboard.md` |
| Asset register | `/assets?view=all\|untagged\|missing\|checked-out\|added-week` | saved views; side panel tabs Details/Tags/Timeline/Documents | — | `pages/04-assets.md` |
| Asset record | `/assets/:id/:tab` | Overview, Financial, Tags, Timeline, Documents, Maintenance, Audits | More menu → Correct location (record fix), Record service, Upload document, Report tag damaged, Request disposal | `pages/05-asset-detail.md` |
| Add / edit asset | `/assets/new`, `/assets/:id/edit` | — | — | `pages/06-asset-form.md` |
| Import assets | `/assets/import` | 4-step wizard | — | `pages/07-asset-import.md` |
| Locations | `/locations/:locationId?` | tree + location detail | Add branch, Add room, Edit, Move to…, Level names, Replace tag | `pages/08-locations.md` |
| Masters | `/masters/:list` | 11 lists | Add field, Import | `pages/09-masters.md` |
| Print tags | `/tags/print`, `/tags/batches`, `/tags/batches/:id`, `/tags/types` | Print tags, Print batches, Tag types | — | `pages/10-tags-print.md` |
| ZPL templates | `/tags/templates/:id` | template list + editor | New template | `pages/11-tags-templates.md` |
| Audits | `/audits/:tab` | Today, Plans, Calendar, To review, Full audit board | New audit plan, Assign tasks | `pages/12-audits.md` |
| Audit result | `/audits/sessions/:id` | Missing, Misplaced, Unknown tags, Found | — | `pages/13-audit-result.md` |
| Missing | `/missing/:tab` | Workbench, Watchlists, Recovered, Write-offs | Request write-off, New watchlist | `pages/14-missing.md` |
| Operations | `/operations/:tab` (+ `/operations/transfers/:id`) | Transfers, Check-outs, Maintenance, Disposals | New transfer, Schedule maintenance, Employee clearance | `pages/15-operations.md` |
| Reports | `/reports`, `/reports/:key`, `/reports/saved`, `/reports/exports` | Catalogue, viewer, Saved and scheduled, Exports | Schedule email, Export | `pages/16-reports.md` |
| Devices | `/devices/:tab` (+ `/devices/:id`) | Handhelds, Enrolment, App releases, handheld detail | Enrol handheld, Disable or wipe, Upload APK | `pages/17-devices.md` |
| Users & Roles | `/users`, `/users/:id`, `/roles`, `/roles/:id`, `/users/invites` | Users, Roles and permissions, Invites, user detail, role editor | Invite user, Reset sign-in, Deactivate | `pages/18-users-roles.md` |
| Settings | `/settings/:section` | Company, Numbering, Audit rules, Security, Notifications, Integrations, Data and backups | Create API key (2 steps), Add webhook | `pages/19-settings.md` |
| Activity log | `/activity?tab=all\|security\|data` | All, Security, Data changes + detail panel | Export | `pages/20-activity-log.md` |

## Links between pages (must work)
- Dashboard quick actions → Add asset, Import assets, Print tags, Audits › New plan, Missing › New watchlist, Devices › Enrol.
- Dashboard "Print tags" link → Tags › Print tags. Asset code anywhere → Asset record.
- Audits › To review row → Audit result. Audit result "Add to watchlist" → Missing.
- Missing write-off approval → Activity log entry. Users › Deactivate warning → Operations › Check-outs (employee clearance).
- Activity log detail "Open …" → the related page (asset, handheld, user, settings, exports, write-offs).
- Reports › Export → appears in Reports › Exports. Activity log › Export → Reports › Exports.
- Login → two-step → Dashboard. "First sign-in? Preview setup" → two-step setup → Dashboard.
- Tags › "ZPL templates" tab ↔ template manager "Print tags / Print batches / Tag types" tabs.
