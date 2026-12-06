# Users & Roles module — implementation plan

Status: **built** (see the end of this file for what is and is not covered). Sources: [design page](../design/pages/18-users-roles.md), [design source](../design/source/Users.dc.html), the `19-users*` screenshots, [DATABASE.md §11](../DATABASE.md), and the code and dev database as of 2026-12-06.

## 1. What the module is for

It decides **who can sign in, to what, and what they can do**. Every other module trusts it: a person's role gives their permissions, their branches limit the data they see, and deactivating them must shut them out everywhere at once.

## 2. Where we are

| Area | Today |
| --- | --- |
| Screen | [UsersPage.tsx](../../apps/web/src/pages/users/UsersPage.tsx) is 1,355 lines of hard-coded people, roles, matrix and invites. Every button only shows a message. |
| Web API | **None.** There is no route to list, create, change or deactivate a user, edit a role, or manage an invite. |
| Sign-in | Web password and two-step sign-in work. Handheld PIN sign-in works. Lockout after 5 wrong attempts works. |
| Invites | Table exists, 5 rows. **Nothing creates, sends or accepts an invite**, and there is no page for the invited person. |
| Password reset | `forgot-password` stores a token and logs it, but **nothing sends it and no page or route uses it**. A forgotten password cannot be recovered. |
| Email | **No mail library or setting exists** anywhere. |
| Permissions | Read from the database on every request, so a role change takes effect at once. 49 permissions in 12 modules; 8 roles. |
| Role levels | `role_permissions.level` is stored but never read. The effective limit comes from the role's data scope and the user's branches. |
| Users | 86: 83 active, 1 invited, 1 locked, 1 deactivated. 64 are handheld-only with a PIN, 13 use both, 6 web-only. None is linked to an employee. |
| Roles | Company Admin 2 users, Branch Manager 6, Auditor 48, Store Keeper 18, Finance 5, Regional Auditor 7 (custom), Tagger and Viewer 0. |
| Who can manage | `user.manage` and `role.manage`: Company Admin only. `user.read`: Company Admin and Branch Manager. |
| Security rules | Already in company settings: two-step required for all, 12-character passwords, 5 attempts then 15 minutes, 30-minute idle, 6-digit PIN. The code uses fixed values instead. |
| Isolation | `users`, `roles`, `invites`, `sessions` are filtered by company only in the database. Branch limits must be applied by the routes. |
| Log | 1,536 sign-in and security entries already in the activity log (module `users`). |

## 3. Scope

| In | Not in |
| --- | --- |
| Users list, detail, role and branch change, deactivate and reactivate, unlock | Single sign-on (SSO) and directory sync |
| Invite, resend, revoke, accept (new public page) | Bulk import of users from Excel |
| Reset two-step, reset PIN, set a password-reset link | Editing the company security rules: that is the Settings section |
| Active sessions with sign-out, one or all | Badge sign-in on handhelds |
| Roles: list, matrix, create, copy, edit, delete (custom roles) | Per-permission branch limits (see 4.5) |
| Safeguards: last admin, own account, privilege limits | Sending real email (see question 1) |
| Every change written to the activity log | |

## 4. Rules

### 4.1 Who sees whom

| Person | Sees | Can change |
| --- | --- | --- |
| Company Admin (`user.manage`) | Every user | Every user, every role |
| Branch Manager (`user.read`) | Users who can work in any of their branches, read only | Nothing |
| Everyone else | Nothing; the menu item is hidden and the routes refuse | |

A user "belongs" to a branch when their scope rows include it, or their role covers all branches. The top-bar branch filters the list the same way as every other section.

### 4.2 Status

| Shown | Rule |
| --- | --- |
| Invited | `status = invited`; has not accepted |
| Active | `status = active` and not locked |
| Locked | `status = locked`, or `locked_until` in the future |
| Deactivated | `status = disabled` |

Locked users unlock by themselves when `locked_until` passes. An admin can unlock earlier. Today the sign-in code treats `status = locked` as permanent and nothing sets it, so one seeded user is locked forever; fix by locking only through `locked_until` and keeping `status = locked` for an admin lock.

### 4.3 Changing a user

- **Role and branches:** apply at once on the next request, with no sign-out needed. Handheld sessions keep working with the new limits.
- **Branches** are required for roles whose scope is not "all branches". A role with all branches ignores them.
- **Signs in on:** web, handheld or both. Moving to handheld-only ends their web sessions; adding web requires a way to set a password (an invite or reset link).
- **Cannot be done to yourself:** deactivate, lock, change your own role, remove your own sign-in method. Nobody is locked out of the last Company Admin: the last active person holding `user.manage` and `role.manage` cannot be deactivated or moved to another role.
- A person can only be given a role whose permissions are all ones they hold themselves.

### 4.4 Deactivate and reactivate

1. A reason is required and kept in the activity log (`users.deactivated_reason`).
2. All web sessions, refresh tokens and handheld sessions end at once; handhelds show the person as signed out.
3. The window warns what they leave behind, counted live: assets checked out to their linked employee, audit tasks assigned to them, approvals waiting on their role. Nothing is reassigned automatically.
4. Their history stays; the user is never deleted (other records point at them).
5. Reactivate sets them back to active; they sign in with the old password and two-step, or a new link if none is set.

### 4.5 Roles and permissions

- A role is a name, a description, a data scope and a set of permissions, from the 49 in the database. Labels, modules and "needs a second person" come from the `permissions` table, so a new permission appears without a code change to this screen.
- **Data scope:** all branches · branches given to each user · locations given to each user.
- **System roles** (Company Admin, Branch Manager, Auditor, Store Keeper, Finance, Tagger, Viewer) can be viewed and copied, not edited or deleted. **Custom roles** can be edited, and deleted only when no user has them.
- **Start from** copies the permissions of an existing role.
- Company Admin always keeps `user.manage`, `role.manage` and `settings.manage`.
- The matrix shows ● full, ◐ own branches only, — none. It is worked out from the role's permissions and data scope (the stored `level` column agrees with that for every seeded role), so it cannot disagree with what the server enforces.
- The two-person rule is stated on the editor: write-off approval and handheld wipe need a second person. A permission marked `needs_second_person` shows a badge.
- A change to a role lists who it affects ("7 users") and is logged with the permissions added and removed.

### 4.6 Invites

| Step | Rule |
| --- | --- |
| Create | Name, work email, role, branches, signs in on. Email must not belong to a user or a pending invite. |
| Link | One-time link, expires after **72 hours**. Only a hash is stored. Shown to the admin once, with a copy button. |
| Accept | Public page. Web users choose a password (12 characters or more, checked against the rule in settings), then set up two-step at first sign-in. Handheld users choose a PIN of the required length. |
| Resend | Makes a new link and a new 72 hours; the old link stops working. |
| Revoke | The link stops working. |
| After use | Status accepted; the user becomes active. Expired invites are marked by a job. |

### 4.7 Sign-in and security actions

| Action | What happens |
| --- | --- |
| Reset two-step | Clears the secret and recovery codes; at the next sign-in they set it up again. Their sessions end. |
| Reset PIN | Server makes a one-time PIN, shown to the admin once; the person must change it at their first handheld sign-in. Their handheld sessions end. |
| Password-reset link | One-time link (30 minutes) shown once; this also completes the forgot-password flow. |
| Unlock | Clears the lock and the failed-attempt count. |
| Sign out a session / all | Revokes that session or all of the person's sessions. |
| Sessions list | Web: browser and place; handheld: device name, model, branch. Since when, last active. |

Every action here needs `user.manage`, is logged with who did it, and never shows a stored secret again.

## 5. Screens

Follows the design; wording from the design page.

- **Users:** four filters (role, branch, status, signs in on), search, count line ("86 users · 83 active · 1 invited · …"), 50 per page, export to CSV. Columns: User, Role, Branch access, Signs in on, Two-step, Status, Last active. "Two-step" shows On, PIN set or Not set. The top-bar branch filters it.
- **User detail** (`/users/:id`): header with Reset two-step or PIN, Deactivate (Reactivate or Unlock when it applies); Role and access (role, signs in on, branch chips, the DB-enforced note); Sign-in and security (PIN, two-step, wrong attempts, last sign-in); Active sessions with Sign out; recent activity for the person.
- **Roles and permissions:** role cards with user counts and Built-in or Custom; "Who can do what" matrix grouped by module with module colours.
- **Role editor** (`/roles/:id`): name, start from, data scope, permission cards per module, two-person note, Save role; delete for unused custom roles.
- **Invites:** pending, expired, accepted and revoked; Resend and Revoke.
- **Windows:** Invite a user, Reset sign-in, Deactivate, and the one-time link or PIN window.
- **New public pages:** `/invite/:token` (accept) and `/reset/:token` (new password), in the same style as sign-in.
- The sample-data label goes. Buttons follow the person's permissions.

## 6. API

All under `/api/users`, `/api/roles`, `/api/invites` with permission checks; the public ones are under `/api/auth`.

| Route | Purpose |
| --- | --- |
| `GET /users` | List with filters, search, paging |
| `GET /users/summary` | Counts for the header line, filter choices |
| `GET /users/export` | CSV of the filtered list |
| `GET /users/:id` | Detail, scopes, security state, activity |
| `GET /users/:id/sessions` | Active sessions |
| `PATCH /users/:id` | Role, signs in on, branches, employee link, name |
| `POST /users/:id/deactivate`, `reactivate`, `unlock` | Status changes |
| `POST /users/:id/reset-mfa`, `reset-pin`, `reset-password-link` | Sign-in actions; one-time results returned once |
| `POST /users/:id/sessions/:sid/revoke`, `sessions/revoke-all` | Sign out |
| `GET /roles`, `GET /roles/:id`, `GET /roles/matrix` | Cards, one role, the matrix |
| `POST /roles`, `PUT /roles/:id`, `DELETE /roles/:id` | Custom roles |
| `GET /permissions` | The catalogue for the editor |
| `GET /invites`; `POST /invites`; `POST /invites/:id/resend`, `revoke` | Invites |
| `GET /api/auth/invite/:token`, `POST /api/auth/invite/:token/accept` | Public accept |
| `GET /api/auth/reset/:token`, `POST /api/auth/reset/:token` | Public reset |
| `POST /api/handheld/pin/change` | Handheld sets a new PIN after a reset |

## 7. Security

- **Tokens:** random, 256-bit, stored as hashes, single use, constant-time compare; invite and reset pages answer the same for unknown, used and expired links.
- **Public routes** are rate-limited per address; accept and reset check password length and the breached-password rule from settings; no account is revealed to be present or absent.
- **No secret is ever returned** after it is created: password, PIN, two-step secret, recovery codes, links.
- **Privilege:** a person cannot give a role holding permissions they lack, cannot change their own role or status, and the last administrator is protected. The checks run on the server inside a transaction with a lock on the administrator rows, so two people cannot remove the last two at once.
- **Branch limits** applied by every user route; a Branch Manager's list and counts never include users from other branches, even by ID.
- **Ending access:** deactivation, reset and role removal revoke sessions and refresh tokens in the same transaction.
- **Log:** every change (who, whom, before and after for roles) goes into the activity log under module `users`, category `security`.
- **Setup:** two-step stays required as set in company settings.

## 8. Speed

86 users now, and companies grow to a few thousand. List, summary and matrix are single queries with indexes on role, status and last active; paging at 50. The matrix and role cards are read once per open. Session lists read an indexed, partial set.

## 9. Database changes (new migration 0038 onward)

- `users.pin_must_change boolean`; `invites.revoked_at`, `revoked_by`, `resent_at`, `resend_count`.
- `app.auth_find_invite(token_hash)` and `app.auth_find_reset(token_hash)` SECURITY DEFINER lookups for the public pages, like the existing sign-in lookups.
- Indexes: `users (company_id, role_id)`, `users (company_id, status)`, `user_scopes (user_id, branch_id)`, `sessions (user_id) WHERE revoked_at IS NULL`.
- Job: mark invites expired; close expired locks; remove used reset tokens.
- Company settings: read `security.web` and `security.handheld` (lockout, password length, PIN length) in the code instead of fixed numbers.
- Update DATABASE.md §11.

## 10. Build order

1. Migration, security settings read from company settings, lock-status fix.
2. Users list, summary, detail, sessions (read only), with the real screen replacing the sample.
3. Edit a user, deactivate, reactivate, unlock, safeguards, session sign-out.
4. Roles: cards, matrix, editor, create, copy, delete; effects on users.
5. Invites: create, resend, revoke, link window; public accept page.
6. Reset two-step, PIN reset with handheld change-PIN, reset-password link and its page.
7. Activity log entries and the person's activity panel; export; notifications.
8. Tests; DATABASE.md; HANDHELD-API.md addition.

Steps 3 and 5–6 carry the most risk (they can lock people out).

## 11. Testing

- **API:** every route per role and branch; a Branch Manager sees only their own branches; Finance and others are refused.
- **Safeguards:** last admin cannot be deactivated, demoted or locked out; own account protected; cannot grant permissions you lack; two simultaneous removals of the last two admins leave one.
- **Invites:** expiry at 72 hours, one use, resend invalidates the old link, revoked and used links refused, duplicate email refused, password rule enforced.
- **Resets:** two-step reset forces new setup; PIN reset forces change on first use; reset link single use and 30 minutes.
- **Ending access:** after deactivation the person's web, refresh and handheld requests are all refused at once.
- **Roles:** edit takes effect on the next request; system roles cannot be changed; custom role in use cannot be deleted; matrix equals what the server enforces for sample users.
- **Agreement:** user counts equal Dashboard and Settings figures.
- **Browser:** invite → copy link → accept → sign in; change role and see menu change; deactivate with a warning; roles matrix; edit custom role. Narrow-screen and accessibility checks. [19-users spec](../../apps/web/tests/e2e) is rewritten for live data.
- Tests create their own users and roles with unique names and leave them deactivated or deleted; they never touch the seeded sign-in accounts.

**Limit:** without an email service, links are shown on screen and passed on by the admin.

## 12. Questions (with recommendations)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Is there a mail service (SMTP or similar) to send invites and reset links? | Build with **copy-the-link** now; add sending later behind one setting, so nothing here changes. |
| 2 | 64 floor staff use only a handheld. Invite each by email, or let an admin create them directly with a one-time PIN? | Keep invites for everyone, plus **"Create with a PIN"** for handheld-only staff without email. Needs a decision because the design only shows invites. |
| 3 | Can a Branch Manager invite or change users in their branch? | **No for now**: read only. Giving `user.manage` to branch managers would also need role limits per branch. |
| 4 | System roles: editable or copy only? | **Copy only**, as DATABASE.md says. Edits go into a custom copy. |
| 5 | Link users to employees (needed for the "checked out assets" warning)? | **Yes**: optional employee picker on the user. Today 0 of 86 are linked, so the warning shows 0 until they are. |
| 6 | Roles with "locations given to each user": choose locations too, or branches only? | Branches now. The data supports locations; add a location picker if you want auditors limited inside a branch. |
| 7 | One Company Admin must always remain. Is a second admin needed for demo and wipe approval? | Yes: there are 2 now; keep at least 2, because wipes need a second person. |
| 8 | Forgot-password is dead today. Complete it? | **Yes**, through the same reset link (shown to an admin or sent by mail once question 1 is answered). |
| 9 | Uncommitted Devices work | Commit it first so Users changes stay separate. |

## 13. Built

Done: users list with filters, search, paging, CSV export and the top-bar branch; person page (role and access, sign-in and security, sessions, activity); invites by link (72 hours, one use, resend, cancel) and accounts with a one-time PIN for handheld-only staff; reset of password (link), two-step and PIN; unlock, deactivate (with what it affects) and reactivate; roles (cards, "who can do what", custom role editor, copy, delete when unused); public invite and reset pages; forgot-password now tells the people who manage users; company security rules (attempts, wait, PIN length, password length) used at web and handheld sign-in; forced PIN change on handheld. Tests: `apps/api/tests/users.test.ts`, PIN test in `devices.test.ts`, `apps/web/tests/e2e/18-users.spec.ts`.

Not covered: no email is sent (links are shown to the administrator to pass on); the password check against known-leaked passwords is a local list only; users are not linked to locations, only to branches.
