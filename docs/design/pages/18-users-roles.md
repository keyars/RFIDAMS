# Users & Roles

**Sidebar item:** Users & Roles · **Module colour:** Purple #A21CAF · **Design source:** `source/Users.dc.html`

## Purpose
Users, roles, permissions and invites.

## Layout
- Header: + New role, **+ Invite user**.
- Tabs: **Users** (filters; table with avatar, role badge, branch access, signs in on, two-step/PIN, status, last active), **Roles and permissions** (6 role cards + "Who can do what" matrix: ● Full, ◐ Own branches only, — None; rows tagged with module colours), **Invites**.
- User detail: header with Reset two-step or PIN, Deactivate; Role and access (role, signs in on, branch chips, DB-enforced note); Sign-in and security; Active sessions.
- Role editor: name, start from, data scope; permission checkbox cards per module; two-person rule note; Save role.

## Tabs, views and windows
- Windows: **Invite a user**, **Reset sign-in** (two-step and/or PIN), **Deactivate** (reason; warns about checked-out assets).

## Rules shown in this design
- Invite links work once and expire after 72 hours.
- Write-off approval and handheld wipe need a second person.

## Screenshots
- `screenshots/19-users--role-editor.png`
- `screenshots/19-users--tab-invites.png`
- `screenshots/19-users--tab-roles-and-permissions.png`
- `screenshots/19-users--user-detail.png`
- `screenshots/19-users--window-deactivate.png`
- `screenshots/19-users--window-invite-user.png`
- `screenshots/19-users--window-reset-two-step-or-pin.png`
- `screenshots/19-users.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Ravi Menon", "Role and access", "Sign-in and security", "Who can do what", "Active sessions"
- **Column headers:** "User", "Role", "Branch access", "Signs in on", "Two-step", "Status", "Last active", "Permission", "Invited", "Invited by"
- **Buttons:** "+ New role", "+ Invite user", "← All users", "Reset two-step or PIN", "Deactivate", "Save changes", "Sign out", "← All roles", "Cancel", "Save role", "Resend", "Revoke", "×"
- **Field labels:** "Role", "Signs in on", "Role name", "Start from", "Data scope", "Full name", "Work email", "Two-step verification", "Handheld PIN", "Reason (kept in the activity log)"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
