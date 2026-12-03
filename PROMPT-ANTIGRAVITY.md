# Prompt for Google Antigravity

Paste the block below into Antigravity after unzipping this pack into the repository root.

---

```
We now build the React web admin UI, and it must match the approved design exactly.

Context:
- The approved design is in docs/design/. Start with docs/design/00-overview.md, then read 01 to 06 in order.
- There is one spec per page in docs/design/pages/. Every page, tab, view and window is screenshotted in docs/design/screenshots/ (see docs/design/05-screen-index.md).
- Design tokens are in docs/design/tokens/tokens.css and tokens.json. Use only these values.
- docs/design/source/*.dc.html are the original design files. Use them to look up exact style values. Never import or ship them.
- Follow the new rule .agents/rules/30-admin-ui-design.md together with the existing AGENTS.md and .agents/rules.
- Hard product rule: all scanning, tag binding/replacement and audit counting happen ONLY in the mobile app on the Chainway handheld. The web admin manages data, plans, reviews, approves and downloads ZPL.

Step 1. Commit the design pack as-is:
"docs(design): add approved admin panel design pack".

Step 2. Plan.
Write docs/design/IMPLEMENTATION-PLAN.md with:
- the component list from 02-components.md, mapped to file paths in the web app;
- the routes from 03-layout-navigation-routes.md;
- the page order from 00-overview.md;
- how you will run the screenshot comparison (Playwright toHaveScreenshot at a 1480x1500 viewport, fonts loaded, against docs/design/screenshots).
Show me the plan and wait for my OK.

Step 3. Foundation.
- Add the tokens (CSS variables imported once at the app root) and load Plus Jakarta Sans 600/700/800 and Inter 400/500/600/700.
- Build the shared components (02-components.md), including the app shell (sidebar, top bar, page header), tabs, KPI card, buttons, inputs, filter chips, badges, data table with bulk bar and pagination, side panel, window (modal), drawer, charts and empty/loading/error states.
- Add a /dev/components page that shows every component in every state.
Commit: "feat(web): design tokens and shared components".

Step 4. Pages.
- Build the pages one at a time, in the order of 00-overview.md: Login, Two-step setup, Dashboard, Assets (register, record, add/edit, import), Locations, Masters, Tags & Printing, ZPL templates, Audits, Audit result, Missing, Operations, Reports, Devices, Users & Roles, Settings, Activity log.
- For each page:
  - build every tab, view and window listed in its spec and the screen index;
  - wire it to the API where the endpoint exists, otherwise to typed mock data that copies the sample data;
  - add the loading, empty and error states;
  - add a Playwright screenshot test for the default view and each tab;
  - run docs/design/06-acceptance-checklist.md.
- Commit each page separately: "feat(web): <page> page matching design". Put the checklist result in the commit body.

Rules while building:
- Do not change layout, order, wording or colours to "improve" them. If something in the design is unclear or seems wrong, stop and ask me.
- Keep every security behaviour shown in the design:
  - hide what a role can't use;
  - typed confirmation, second approver and logged reason for risky actions;
  - short-lived download links;
  - CSV/Excel injection guard;
  - escaped ZPL;
  - API key shown once.
- Keep the code accessible: keyboard navigation, focus trap in windows, aria labels on icon buttons and charts.

Start with Step 1 and Step 2 now.
```
