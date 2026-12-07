# RFID Asset Management — Handheld app design and build pack

The approved design of the Android handheld app (Chainway C72 / C66), packed so Google Antigravity can build it exactly. All 12 modules and 89 pages are design approved.

## What's inside
```
README.md                              ← this file
PROMPT-ANTIGRAVITY.md                  ← the first prompt to paste into Antigravity
.agents/rules/40-handheld-ui-design.md ← standing rule: the handheld app must follow this design
docs/mobile/
  MOBILE_APP.md                        ← the build pack: rules, stack, theme, shell, Chainway reader,
                                         offline and sync, security, audit logic, every screen,
                                         API summary, build order with prompts, device tests
  tokens/tokens.json                   ← colours, type, sizes, radii, high-contrast values
  screenshots/*.png                    ← every approved screen (88 pictures for 89 pages)
  source/*.dc.html                     ← the original design files (reference only)
```

## How to add it to your project
1. Unzip into the root of the mobile repository. It adds `docs/mobile/` and `.agents/rules/40-handheld-ui-design.md`. Nothing existing is replaced.
2. Make sure `DATABASE.md` is at `docs/DATABASE.md`.
3. Paste the prompt from `PROMPT-ANTIGRAVITY.md`, approve the plan, then paste the phase prompts from `MOBILE_APP.md` section 12 one at a time.
4. Test each phase on a real handheld before the next one.

## Modules (89 pages)
Start and security (8) · Global and navigation (4) · Scanner device (5) · Dashboard (6) · Inventory (9) · Scan (10) · Tasks and task flows (25) · Calendar (4) · Reports (7) · Sync and offline (4) · Notifications (1) · More and settings (6).

Screenshots show the first screen-height of each page. Long pages (for example the Dashboard) continue in the source file.
