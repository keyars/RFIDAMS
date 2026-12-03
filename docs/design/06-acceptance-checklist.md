# Acceptance checklist (per page)

Run this before marking a page done. Compare the built page side by side with its screenshots at a 1440–1480 px window width.

## Visual match
- [ ] The page uses only values from `tokens/tokens.css`: no new colours, radii, shadows or font sizes.
- [ ] The sidebar is identical on every page, and the correct item is highlighted.
- [ ] The page header matches: module-colour icon tile, breadcrumb, title (24/800 Plus Jakarta Sans), buttons in the same order, with the primary button last.
- [ ] Tabs: same names and order, module-colour underline, count pills.
- [ ] KPI cards, tables, side panels and charts sit in the same grid with the same gaps (16 px between sections, 12 px between cards).
- [ ] Badges use the right status colours. Text on tints uses the module **text** colour.
- [ ] Every window in the screen index opens from the same button. Each has the same fields, info box and confirm label.
- [ ] Copy matches the "Exact text" list in the page spec. Sentence case, no exclamation marks.
- [ ] A screenshot diff (Playwright `toHaveScreenshot`, 1% pixel tolerance, fonts loaded) against `screenshots/` passes for the default view and every tab.

## Behaviour
- [ ] The URL reflects the tab or sub-view. Back and forward work.
- [ ] Lists page, sort and filter on the server. "Select all N matching" creates a background job.
- [ ] Loading skeletons, empty state and error-with-retry exist for every list.
- [ ] Windows: focus is trapped, Esc and × close them, the backdrop click does nothing, and focus returns to the opener.
- [ ] Destructive or risky actions follow `04-interaction-patterns.md`: typed confirmation, second approver, reason logged.
- [ ] Every action that changes data writes an Activity log entry with before → after values.
- [ ] The branch switcher in the top bar filters the page.

## Security (UI side; the API enforces it too)
- [ ] Sidebar items, tabs, buttons and columns the role can't use are hidden. The Financial tab is shown only with the "view financial" permission.
- [ ] No secrets in the UI after creation (API key shown once). No PII in URLs.
- [ ] Exports and downloads go through short-lived links. CSV and Excel cells starting with `= + - @` are neutralised.
- [ ] ZPL previews and downloads use the escaped template output only.
- [ ] Nothing in the web admin can scan, bind a tag or run an audit. Those happen on the handheld app only.

## Accessibility
- [ ] axe-core shows no serious or critical issues.
- [ ] All controls are reachable by keyboard with a visible focus ring (2 px Cobalt).
- [ ] Charts have an `aria-label` and a legend. Badges are never colour-only.
