# Sign in

**Sidebar item:** Login · **Module colour:** none (sign-in) · **Design source:** `source/Login.dc.html`

## Purpose
Lets staff sign in to the web admin with work email + password, then a two-step code.

## Layout
- Split screen: left half navy `#0B1B3F` brand panel (logo, headline "Every asset, every location, one register.", three ticked benefits with module-coloured check tiles, footer "Protected by two-step verification · all activity is logged"). Right half `#F5F7FB` with a centred white card (radius 18, ~420 px wide).
- Card: "Sign in" (heading 24/800), sub-line, Work email, Password with Show toggle and "Forgot password?" link, full-width primary "Continue".

## Tabs, views and windows
- **Sign in** → **Two-step code** (6-digit input, "Verify", "← Back") → Dashboard.
- **Forgot password**: email field, "Send reset request", "← Back to sign in". The message never says whether the email exists.
- **Error state** (link "Preview error state" in the design only): red message under the field, field border red.
- "First sign-in? Preview setup" link → first-time two-step setup page (design-only shortcut; in the app this happens automatically for new users).

## Rules shown in this design
- Password at least 12 characters (Settings › Security). Lock after 5 wrong attempts for 15 minutes.
- Two-step verification is required for every web user.
- Never reveal which part was wrong ("Email or password is incorrect").

## Screenshots
- `screenshots/01-login--forgot-password.png`
- `screenshots/01-login--two-step-code.png`
- `screenshots/01-login.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Every asset, every location, one register.", "Sign in", "Two-step verification", "Reset your password"
- **Column headers:** —
- **Buttons:** "Forgot password?", "Continue", "Preview error state", "← Back", "← Back to sign in", "Send reset request"
- **Field labels:** "Work email", "Password", "Recovery code", "Verification code"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
