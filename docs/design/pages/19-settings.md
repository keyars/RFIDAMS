# Settings

**Sidebar item:** Settings · **Module colour:** Slate #475569 · **Design source:** `source/Settings.dc.html`

## Purpose
Company-wide configuration. Only Company Admins can change it; every change is logged.

## Layout
- Side menu with 7 sections, content on the right, Discard / **Save changes** at the bottom:
  - Company (fields + logo upload) · Numbering (pattern + live example per ID type) · Audit rules (selects) · Security (3 groups: web sign-in, handheld sign-in, network) · Notifications (event × Email / In app / Handheld grid) · Integrations (ERP, SSO, email cards; API keys; webhooks) · Data and backups (retention selects; backup status, export all, request restore).

## Tabs, views and windows
- **Create API key**: step 1 form (name, access checkboxes, expiry, allowed IPs) → step 2 key shown once with Copy. **Add webhook**: HTTPS URL, events, signing note.

## Rules shown in this design
- Keys are stored hashed and shown once; webhooks are HMAC-SHA256 signed, private addresses blocked, retried 24 h.
- Restores need two Company Admins.

## Screenshots
- `screenshots/20-settings--section-audit-rules.png`
- `screenshots/20-settings--section-data-and-backups.png`
- `screenshots/20-settings--section-integrations.png`
- `screenshots/20-settings--section-notifications.png`
- `screenshots/20-settings--section-numbering.png`
- `screenshots/20-settings--section-security.png`
- `screenshots/20-settings--window-add-webhook.png`
- `screenshots/20-settings--window-create-key.png`
- `screenshots/20-settings.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Company", "Asset ID and tag numbering", "Audit rules", "Notifications", "API keys", "Webhooks", "How long we keep data", "Backups", "Branding"
- **Column headers:** "When", "Who", "Email", "In app", "Handheld", "Name", "Key", "Access", "Last used", "Sends to", "Events", "Last delivery"
- **Buttons:** "Upload logo", "+ Create key", "Revoke", "+ Add webhook", "Export all company data", "Request a restore", "Discard", "Save changes", "×", "Copy"
- **Field labels:** "Name", "Expires", "Allowed IP addresses", "Send to (HTTPS only)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
