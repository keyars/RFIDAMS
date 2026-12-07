# Prompt for Google Antigravity

Paste the block below into Antigravity after unzipping this pack into the root of the mobile repository. Then paste the phase prompts from `docs/mobile/MOBILE_APP.md` section 12, one at a time.

---

```
We now build the React Native Android handheld app for the Chainway C72 / C66, and it must match the approved design exactly.

Context:
- The build pack is docs/mobile/MOBILE_APP.md. Read all of it before writing code.
- The database is described in docs/DATABASE.md. Local tables, sync streams and enum values must use its names.
- Every approved screen is in docs/mobile/screenshots/ (88 pictures covering 89 pages). Section 5.5 of MOBILE_APP.md maps screen IDs to files.
- Design tokens are in docs/mobile/tokens/tokens.json. Use only these values.
- docs/mobile/source/*.dc.html are the original design files. Use them to look up exact text, colours and the parts of long screens below the fold. Never import or ship them.
- Follow the new rule .agents/rules/40-handheld-ui-design.md together with the existing AGENTS.md and .agents/rules.
- Hard product rule: all scanning, tag assigning and audits happen ONLY in this app with the built-in Chainway reader. The web admin manages data.

Step 1. Commit the pack as-is:
"docs(mobile): add approved handheld design and build pack".

Step 2. Plan.
Write docs/mobile/IMPLEMENTATION-PLAN.md with:
- the phases P1 to P11 from section 12, each with its screens, files and checks;
- the native Chainway module plan (SDK version, class names, trigger key codes per model) for section 6;
- the local database schema for section 7.1;
- the list of API endpoints you need from section 11 and which already exist in the backend.
Show me the plan and wait for my OK.

Step 3. Build phase by phase.
- Start with P1. I will paste each phase prompt from section 12.
- After each phase, run its checks on the handheld, commit with the screen IDs in the message, and stop for my review before the next phase.
- If a screen needs data or an endpoint that doesn't exist yet, use typed mock data that copies the sample data in the design, and list it in IMPLEMENTATION-PLAN.md under "Waiting for backend".
- If anything in the design or the pack is unclear, ask me instead of guessing.
```
