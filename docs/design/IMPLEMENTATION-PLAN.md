# RFID Asset Management — Admin Web UI Implementation Plan

This plan maps the approved design pack (`docs/design/00-overview.md` through `06-acceptance-checklist.md` and `docs/design/pages/01…20-*.md`) to a production React + TypeScript web application, component by component and page by page.

---

## 1. Repository Layout & Tech Stack

Because `/Users/keyar/RFIDAMS` currently contains only the design pack (no starter web app, backend API, `AGENTS.md`, or `.agents/rules/30-admin-ui-design.md` yet), we propose scaffolding the React web admin cleanly under `apps/web/` so future backend/mobile apps can live alongside it without colliding with `docs/design/`.

```text
apps/web/
  index.html
  package.json
  tsconfig.json
  vite.config.ts
  playwright.config.ts
  src/
    main.tsx
    App.tsx
    styles/
      tokens.css                  # Copied/imported verbatim from docs/design/tokens/tokens.css
      reset.css                   # Base typography, tabular-nums helpers, focus ring (2px Cobalt)
    config/
      modules.ts                  # Module palette tokens, sidebar groups, exact SVG icon paths
      permissions.ts              # RBAC permission keys & role-visibility guards
    context/
      AuthContext.tsx             # Session, active user, role permissions, 2FA state
      BranchContext.tsx           # Global top-bar branch switcher state
      JobsContext.tsx             # Background jobs tray & live status updates
      ActivityContext.tsx         # Client-side activity log recorder (wires to API when available)
    services/
      apiClient.ts                # Typed HTTP client with automatic fallback to typed mock data
      security.ts                 # CSV/Excel formula guard (= + - @), ZPL validator/escaper, short-lived link helper
      format.ts                   # Numbers (1,248,560), money (AED 5,850.00 / AED 2.1M), dates (3 Dec 2026), paths (› / ·)
    mocks/                        # Typed mock datasets matching the approved sample data per module
    components/                   # Shared components from 02-components.md (Section 2 below)
    pages/                        # All 20 pages + /dev/components showcase (Section 4 below)
  tests/
    e2e/
      helpers/
        screenshot.ts             # Font-ready waiter, deterministic clock/state, axe-core runner
      *.spec.ts                   # Per-page Playwright screenshot & checklist tests
```

### Core Packages
- **Runtime:** React 19, TypeScript 5, Vite 6, React Router v7 (`react-router-dom`).
- **Fonts (self-hosted for deterministic screenshot parity):** `@fontsource/plus-jakarta-sans` (600, 700, 800) and `@fontsource/inter` (400, 500, 600, 700), plus matching `<link>` fallback if needed.
- **Styling:** Plain CSS / CSS Modules consuming **only** CSS custom properties from `tokens.css` (zero invented colours, radii, shadows, or font sizes).
- **Icons:** Exact 24×24 stroke SVG paths extracted from `docs/design/source/*.dc.html` (`var M = {…}`) into `apps/web/src/components/icons/Icons.tsx` (never importing or shipping `.dc.html` files).
- **Charts:** Lightweight bespoke SVG chart components matching exact pixel geometry, rounded bar tops, dashed forecast lines, and rings in `docs/design/screenshots/`, each with `role="img"` and descriptive `aria-label`.
- **Testing:** `@playwright/test` + `@axe-core/playwright` + Vitest (unit tests for ZPL safety, CSV/Excel injection guard, formatters, RBAC guards).

---

## 2. Shared Component Map (`02-components.md` → File Paths)

Every section of `docs/design/02-components.md` maps directly to reusable components under `apps/web/src/components/`:

| `02-components.md` Section | Components / Exports | File Path(s) |
|---|---|---|
| **§1 App shell** | `AppShell`, `Sidebar`, `TopBar`, `GlobalSearch`, `BranchSwitcher`, `JobsButton`, `NotificationsButton`, `UserChip` | `apps/web/src/components/shell/AppShell.tsx`<br>`apps/web/src/components/shell/Sidebar.tsx`<br>`apps/web/src/components/shell/TopBar.tsx`<br>`apps/web/src/components/shell/AppShell.module.css` |
| **§2 Page header** | `PageHeader` (44×44 module tile, breadcrumb, h1, optional count/status badge, action buttons with primary last) | `apps/web/src/components/shell/PageHeader.tsx`<br>`apps/web/src/components/shell/PageHeader.module.css` |
| **§3 Tabs** | `Tabs`, `TabItem` (`role="tablist"`, arrow-key navigation, 2px module underline, count pills, link-tab variant) | `apps/web/src/components/navigation/Tabs.tsx`<br>`apps/web/src/components/navigation/Tabs.module.css` |
| **§4 Settings-style side menu** | `SideMenu`, `SideMenuItem` (`aria-current="page"`, Settings neutral tint & Masters module tint + count) | `apps/web/src/components/navigation/SideMenu.tsx`<br>`apps/web/src/components/navigation/SideMenu.module.css` |
| **§5 KPI card** | `KpiCard`, `DashboardKpiCard` (module icon tile, delta pill, sparkline) | `apps/web/src/components/data-display/KpiCard.tsx`<br>`apps/web/src/components/data-display/KpiCard.module.css` |
| **§6 Buttons** | `Button` (`primary`, `secondary`, `destructive`, `destructive-outline`, `approve`, `module`), `LinkButton`, `IconButton` (required `aria-label`), `DropdownMenu` | `apps/web/src/components/primitives/Button.tsx`<br>`apps/web/src/components/primitives/Button.module.css`<br>`apps/web/src/components/primitives/DropdownMenu.tsx` |
| **§7 Inputs** | `TextField`, `SelectField`, `TextArea`, `SearchInput`, `Checkbox`, `Radio`, `ChoiceCard`, `TypedConfirmInput`, `ToggleSwitch` | `apps/web/src/components/forms/TextField.tsx`<br>`apps/web/src/components/forms/SelectField.tsx`<br>`apps/web/src/components/forms/ChoiceCard.tsx`<br>`apps/web/src/components/forms/TypedConfirmInput.tsx`<br>`apps/web/src/components/forms/Controls.module.css` |
| **§8 Filter chips** | `FilterBar`, `FilterChip` (applied module tint vs empty white, `+ Filter` dashed, `More filters` link) | `apps/web/src/components/filters/FilterBar.tsx`<br>`apps/web/src/components/filters/FilterChip.tsx`<br>`apps/web/src/components/filters/FilterBar.module.css` |
| **§9 Badges and pills** | `StatusBadge` (success/danger/warning/neutral/module + optional dot), `CountPill`, `CodeChip`, `LiveDot` | `apps/web/src/components/primitives/Badge.tsx`<br>`apps/web/src/components/primitives/Badge.module.css` |
| **§10 Data table** | `DataTable`, `BulkActionBar` (dark navy bar + "Select all N matching"), `TablePagination` (50/page, Previous/Next) | `apps/web/src/components/table/DataTable.tsx`<br>`apps/web/src/components/table/BulkActionBar.tsx`<br>`apps/web/src/components/table/TablePagination.tsx`<br>`apps/web/src/components/table/DataTable.module.css` |
| **§11 Detail panels** | `SideDetailPanel` (320px right panel + mini-tabs), `DetailGrid` (2–3 col uppercase labels), `ActivityDetailPanel` (before → after diff chips) | `apps/web/src/components/panels/SideDetailPanel.tsx`<br>`apps/web/src/components/panels/DetailGrid.tsx`<br>`apps/web/src/components/panels/ActivityDetailPanel.tsx`<br>`apps/web/src/components/panels/Panels.module.css` |
| **§12 Windows (modals)** | `ModalWindow` (`role="dialog"`, `aria-modal`, focus trap, Esc/× close, inert backdrop, return focus), `InfoBox` (grey/amber/red) | `apps/web/src/components/overlay/ModalWindow.tsx`<br>`apps/web/src/components/overlay/InfoBox.tsx`<br>`apps/web/src/components/overlay/ModalWindow.module.css` |
| **§13 Drawer** | `Drawer` (right-side slide-over panel for Dashboard Customize widgets) | `apps/web/src/components/overlay/Drawer.tsx`<br>`apps/web/src/components/overlay/Drawer.module.css` |
| **§14 Charts** | `DonutChart`, `BarChart` (grouped & stacked), `Sparkline`, `ForecastLineChart`, `ProgressBar`, `RingProgress` | `apps/web/src/components/charts/DonutChart.tsx`<br>`apps/web/src/components/charts/BarChart.tsx`<br>`apps/web/src/components/charts/Sparkline.tsx`<br>`apps/web/src/components/charts/ForecastLineChart.tsx`<br>`apps/web/src/components/charts/ProgressBar.tsx`<br>`apps/web/src/components/charts/RingProgress.tsx`<br>`apps/web/src/components/charts/Charts.module.css` |
| **§15 Lists & specialised cards** | `Card`, `Timeline`, `StepList`, `WizardHeader`, `LocationTree`, `ZplCodeEditor` (navy bg, line numbers, amber `{{placeholder}}` highlight) | `apps/web/src/components/primitives/Card.tsx`<br>`apps/web/src/components/data-display/Timeline.tsx`<br>`apps/web/src/components/data-display/StepList.tsx`<br>`apps/web/src/components/data-display/WizardHeader.tsx`<br>`apps/web/src/components/data-display/LocationTree.tsx`<br>`apps/web/src/components/editors/ZplCodeEditor.tsx` |
| **§16 Empty, loading, error states** | `EmptyState`, `TableSkeleton`, `CardSkeleton`, `ErrorBanner` (with Retry), `FieldError` | `apps/web/src/components/feedback/EmptyState.tsx`<br>`apps/web/src/components/feedback/Skeleton.tsx`<br>`apps/web/src/components/feedback/ErrorBanner.tsx`<br>`apps/web/src/components/feedback/Feedback.module.css` |
| **Icons & Showcase** | `ModuleIcon`, `UiIcon` + `/dev/components` catalogue | `apps/web/src/components/icons/Icons.tsx`<br>`apps/web/src/pages/dev/ComponentsShowcasePage.tsx` |

---

## 3. Routes & Cross-Page Navigation (`03-layout-navigation-routes.md`)

All tabs and sub-views are URL-addressable so deep links and browser Back/Forward work cleanly.

| Group | Page | Route(s) | Tabs / Sub-views |
|---|---|---|---|
| **Dev** | Components showcase | `/dev/components` | Every shared component in every state (dev/test route) |
| **Auth** | Sign in | `/login` (`?step=2fa\|forgot&error=1`) | Sign in → Two-step code; Forgot password; Error state |
| **Auth** | First-time two-step setup | `/login/setup-2fa` (`?step=qr\|recovery`) | QR + code → Recovery codes |
| **Overview** | Dashboard | `/` (`?customize=1`) | Default view + Customize widgets drawer |
| **Register** | Asset register | `/assets` (`?view=all\|untagged\|missing\|checked-out\|added-week&selected=:id&panel=details\|tags\|timeline\|documents`) | Saved views + right side panel mini-tabs |
| **Register** | Asset record | `/assets/:id` → `/assets/:id/:tab` | `overview`, `financial` (permission-gated), `tags`, `timeline`, `documents`, `maintenance`, `audits` |
| **Register** | Add / edit asset | `/assets/new`, `/assets/:id/edit` | Full-page form |
| **Register** | Import assets | `/assets/import` | 4-step wizard (`upload`, `map`, `check`, `import`) |
| **Register** | Locations | `/locations`, `/locations/:locationId` | Tree + detail + child table + 6 modals |
| **Register** | Masters | `/masters`, `/masters/:list` | 11 reference lists + edit panel + 2 modals |
| **RFID** | Tags & Printing | `/tags`, `/tags/print`, `/tags/batches`, `/tags/batches/:id`, `/tags/types` | Print tags (4 steps), Print batches (+ detail), Tag types |
| **RFID** | ZPL templates | `/tags/templates`, `/tags/templates/:id` | Template list + editor + safety checks + versions + New template modal |
| **RFID** | Audits | `/audits`, `/audits/:tab` | `today`, `plans`, `calendar`, `to-review`, `full-board` + 2 modals |
| **RFID** | Audit result | `/audits/sessions/:id` (`?tab=missing\|misplaced\|unknown\|found`) | Missing, Misplaced, Unknown tags, Found + review/approve panel |
| **RFID** | Missing | `/missing`, `/missing/:tab` | `workbench`, `watchlists`, `recovered`, `write-offs` + 2 modals |
| **Operations** | Operations | `/operations`, `/operations/:tab`, `/operations/transfers/:id` | `transfers` (+ transfer detail), `check-outs`, `maintenance`, `disposals` + 3 modals |
| **Operations** | Reports | `/reports`, `/reports/:key`, `/reports/saved`, `/reports/exports` | Catalogue, report viewer, Saved and scheduled, Exports + 2 modals |
| **Admin** | Devices | `/devices`, `/devices/:tab`, `/devices/:id` | `handhelds` (+ handheld detail), `enrolment`, `releases` + 3 modals |
| **Admin** | Users & Roles | `/users`, `/users/:id`, `/roles`, `/roles/:id`, `/roles/new`, `/users/invites` | Users (+ user detail), Roles & permissions (+ role editor), Invites + 3 modals |
| **Admin** | Settings | `/settings`, `/settings/:section` | `company`, `numbering`, `audit-rules`, `security`, `notifications`, `integrations`, `data-backups` + 2 modals |
| **Admin** | Activity log | `/activity` (`?tab=all\|security\|data&event=:id`) | All, Security, Data changes + right detail panel + Export modal |

### Required Cross-Page Links (Verified in E2E Tests)
- Dashboard quick actions → `/assets/new`, `/assets/import`, `/tags/print`, `/audits/plans?modal=new-plan`, `/missing/watchlists?modal=new-watchlist`, `/devices/enrolment?modal=enrol`.
- Dashboard "Print tags" → `/tags/print`; any asset code → `/assets/:id/overview`.
- Audits › To review row → `/audits/sessions/:id`; Audit result "Add to watchlist" → `/missing/watchlists`.
- Missing write-off approval → `/activity`; Users › Deactivate checked-out warning → `/operations/check-outs`.
- Activity log detail "Open …" → target record/page (asset, handheld, user, settings, exports, write-offs).
- Reports › Export and Activity log › Export → `/reports/exports`.
- Login → 2FA → `/` and "First sign-in? Preview setup" → `/login/setup-2fa` → `/`.
- Tags & Printing ↔ ZPL templates sibling tabs.

---

## 4. Build Order (`00-overview.md` & `PROMPT-ANTIGRAVITY.md`)

Each step ends with running `docs/design/06-acceptance-checklist.md`, Playwright screenshot tests, `axe-core` accessibility verification, and a dedicated Git commit.

| Order | Milestone / Page | Tabs, Sub-views & Windows | Reference Screenshots | Commit Message |
|---|---|---|---|---|
| **Step 1** | Design pack baseline | Committed as-is | All 99 PNGs | `docs(design): add approved admin panel design pack` *(Done)* |
| **Step 2** | Implementation plan | `docs/design/IMPLEMENTATION-PLAN.md` | — | *(Awaiting owner OK)* |
| **Step 3** | Foundation & shared components | Tokens, fonts, all 16 component groups, app shell, routing scaffold, `/dev/components` | `00-theme.png` (1) | `feat(web): design tokens and shared components` |
| **4.1** | Login | Sign in, Two-step code, Forgot password, Error state | `01-login*.png` (3) | `feat(web): login page matching design` |
| **4.2** | First-time two-step setup | Step 1 QR + 6-digit verify, Step 2 Recovery codes | `02-login-mfa-setup*.png` (2) | `feat(web): two-step setup page matching design` |
| **4.3** | Dashboard | KPI row, Tagging donut, Audit 14d bars, Quick actions, Missing by age, Category donut, Live scan sessions, Coverage/Due/Recent, Customize widgets drawer | `03-dashboard.png`, `04-dashboard-customize*.png` (3) | `feat(web): dashboard page matching design` |
| **4.4** | Asset register | Saved-view tabs (All, Untagged, Missing, Checked out, Added this week), filter chips, dark bulk bar, table + pagination, right side panel (Details/Tags/Timeline/Documents) | `05-assets*.png` (7) | `feat(web): assets register page matching design` |
| **4.5** | Asset record | Overview, Financial (permission-gated), Tags, Timeline, Documents, Maintenance, Audits + More menu & 5 windows (incl. Report tag damaged) | `06-asset-detail*.png` (9) | `feat(web): asset detail page matching design` |
| **4.6** | Add / edit asset | Full-page sectioned form, dynamic category custom fields, upload zone, sticky footer | `07-asset-form.png` (1) | `feat(web): asset form page matching design` |
| **4.7** | Import assets | 4-step wizard, summary tiles, attention table, column mapping, options, formula guard | `08-asset-import.png` (1) | `feat(web): asset import page matching design` |
| **4.8** | Locations | Collapsible tree, detail header/KPIs/settings, child table, 6 windows (Add branch, Add room, Edit, Move to… with typed confirm & audit warning, Level names, Replace tag) | `09-locations*.png` (5) | `feat(web): locations page matching design` |
| **4.9** | Masters | 11-list side menu, filterable table, right edit panel + custom fields, Add field & Import windows | `10-masters*.png` (3) | `feat(web): masters page matching design` |
| **4.10** | Tags & Printing | Print tags (4-step flow + recent batches), Print batches (+ batch detail), Tag types | `11-tags-print*.png` (3) | `feat(web): tags print page matching design` |
| **4.11** | ZPL templates | Template list, placeholder chips, navy ZPL editor, 5 safety checks, versions, New template window | `12-tags-templates*.png` (2) | `feat(web): zpl templates page matching design` |
| **4.12** | Audits | Today, Plans, Calendar, To review, Full audit board + New audit plan & Assign tasks windows | `13-audits*.png` (7) | `feat(web): audits page matching design` |
| **4.13** | Audit result | Summary ring + tiles, Missing / Misplaced / Unknown tags / Found tabs, per-row & bulk decisions, Review & approve panel (no self-approval) | `14-audit-result*.png` (4) | `feat(web): audit result page matching design` |
| **4.14** | Missing | Workbench, Watchlists, Recovered, Write-offs + Request write-off (2-approver chain) & New watchlist windows | `15-missing*.png` (6) | `feat(web): missing page matching design` |
| **4.15** | Operations | Transfers (+ TR-121 detail), Check-outs, Maintenance, Disposals + New transfer, Schedule maintenance & Employee clearance windows | `16-operations*.png` (8) | `feat(web): operations page matching design` |
| **4.16** | Reports | Catalogue (8 groups), Report viewer (grouped bar + totals), Saved & scheduled, Exports + Schedule email & Export windows | `17-reports*.png` (6) | `feat(web): reports page matching design` |
| **4.17** | Devices | Handhelds (+ detail & remote settings), Enrolment (steps + codes), App releases (signed APK rollout) + Enrol, Disable/wipe & Upload APK windows | `18-devices*.png` (7) | `feat(web): devices page matching design` |
| **4.18** | Users & Roles | Users (+ detail), Roles & permissions (+ matrix & role editor), Invites + Invite, Reset 2FA/PIN & Deactivate windows | `19-users*.png` (8) | `feat(web): users and roles page matching design` |
| **4.19** | Settings | 7 sections (Company, Numbering, Audit rules, Security, Notifications, Integrations, Data & backups) + Create API key (2-step, shown once) & Add webhook windows | `20-settings*.png` (9) | `feat(web): settings page matching design` |
| **4.20** | Activity log | All / Security / Data changes tabs, integrity badge, filters, event table, right detail panel (before → after diffs), Export window (CSV/Excel/JSON chain proof) | `21-activity*.png` (4) | `feat(web): activity log page matching design` |

*(Total: 99 screenshots mapped across Foundation + 20 pages.)*

---

## 5. Screenshot Comparison & Acceptance Verification Plan

### Font Loading & Determinism
1. Bundle **Plus Jakarta Sans** (`600`, `700`, `800`) and **Inter** (`400`, `500`, `600`, `700`) via `@fontsource/*` so Playwright tests never depend on external CDN latency or network availability.
2. Every Playwright screenshot test awaits:
   - `await page.evaluate(() => document.fonts.ready)`
   - Explicit verification that both `Plus Jakarta Sans` and `Inter` font faces have `status === 'loaded'`.
   - Frozen animations (`animations: 'disabled'`) and deterministic date/mock fixtures matching the sample data (`Thu 3 Dec 2026`).

### Viewport & `toHaveScreenshot` Configuration
> **Important dimension note for owner review:** All 99 PNG files in `docs/design/screenshots/` have exact pixel dimensions **`1466 × 1392`**, whereas `PROMPT-ANTIGRAVITY.md` specifies a **`1480 × 1500`** viewport. Because Playwright's `toHaveScreenshot` requires identical pixel dimensions when diffing directly against existing PNGs, we propose configuring two Playwright projects in `apps/web/playwright.config.ts`:

1. **`design-parity` (direct comparison against `docs/design/screenshots/*.png`):**
   - `viewport: { width: 1466, height: 1392 }`, `deviceScaleFactor: 1`
   - `snapshotPathTemplate: '{testDir}/../../../docs/design/screenshots/{arg}.png'`
   - `expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled' } }`
   - Runs `await expect(page).toHaveScreenshot('03-dashboard')` (matching each filename in `05-screen-index.md`) for the default view, every tab, and every modal window.
2. **`viewport-1480` (prompt-specified viewport & responsive check):**
   - `viewport: { width: 1480, height: 1500 }`, `deviceScaleFactor: 1`
   - Verifies zero horizontal page scroll (`document.documentElement.scrollWidth <= 1480`), tests `1280px` desktop floor and `<1024px` collapsed icon sidebar, and captures regression snapshots under `apps/web/tests/e2e/__snapshots__/`.
3. **Accessibility (`axe-core`) & Checklist:**
   - Every page spec runs `@axe-core/playwright` asserting zero `serious` or `critical` violations.
   - Keyboard navigation (Tab focus rings, arrow keys on tabs, modal focus trap + Esc/× close + inert backdrop + focus return) and security rules (RBAC hiding, typed confirm, ZPL validation, CSV injection neutralisation, no web scanning controls) are tested alongside each page and logged in the commit body per `docs/design/06-acceptance-checklist.md`.

### Running Tests Locally
```bash
cd apps/web
npm run test:unit                     # Vitest (ZPL safety, CSV guard, RBAC, formatters)
npm run test:e2e -- --project=design-parity
npm run test:e2e -- --project=viewport-1480
```

---

## 6. Security, Data & Product Rules Enforced Across All Pages

1. **Handheld-only scanning:** Zero UI actions to scan RFID, bind tags, replace tags live, or count audits. Relevant views explicitly state that scanning/binding happens on Chainway handhelds only.
2. **RBAC visibility:** Sidebar items, tabs (e.g., Asset › Financial requires `view_financial`), action buttons, and columns are omitted from the DOM when the active role lacks permission.
3. **High-risk action safeguards:**
   - Typed location code confirmation for large moves (`Locations › Move to…`).
   - Second approver + no self-approval on audit results, write-offs (`Requester → Branch Manager → Finance`), handheld wipes, and backup restores (`2 Company Admins`).
   - Mandatory logged reason for disable/wipe handheld, deactivate user, write-off, and record fixes.
4. **Data & export hygiene:**
   - CSV/Excel cell neutralisation for values beginning with `=`, `+`, `-`, or `@`.
   - Short-lived (5-minute) download tokens; export retention 7 days; every download writes to the Activity log.
   - ZPL template validator enforcing `^FH` escaping, `{{epc}}` strictly inside `^RFW`, and rejecting forbidden printer commands (`^JU`, `~JR`, `^DF`, etc.).
   - API keys displayed once on creation; recovery codes displayed once during 2FA setup.
5. **Sample data pill:** Controlled by a single flag (`VITE_SHOW_SAMPLE_BADGE`, default `true` in mock/parity mode so screenshots match `docs/design/screenshots/`, and automatically `false` when wired to live API endpoints per `00-overview.md` §7).

---

## 7. Open Items for Your OK Before Starting Step 3

Please confirm or let me know if you want any adjustments before I scaffold Step 3:

1. **App location:** Is `apps/web/` good for the React web admin (or do you prefer the React app directly in the repository root `/Users/keyar/RFIDAMS`, or are you going to unzip an existing starter repo first)?
2. **Missing starter rules:** `AGENTS.md` and `.agents/rules/30-admin-ui-design.md` were not present in the folder — should I proceed using `docs/design/` + `PROMPT-ANTIGRAVITY.md` as the standing rules, or will you add those files first?
3. **Screenshot comparison viewport:** Are you happy with running `design-parity` at **`1466 × 1392`** (exact pixel match to all 99 reference PNGs in `docs/design/screenshots/`) alongside **`1480 × 1500`** (`viewport-1480`) in Playwright?
