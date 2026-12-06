# Notifications — implementation plan

Status: **built** (see section 13 for what is and is not covered). Sources: [design: top bar and Settings](../design/02-components.md), [design: Settings page](../design/pages/19-settings.md), [DATABASE.md §15](../DATABASE.md), [HANDHELD-API.md](../HANDHELD-API.md), [Settings plan](settings_implementation_plan.md), and the code and dev database as of 2026-12-06.

## 1. What the module is for

Tell the right people about the things that need them, in the place they will see it, once, with a link to act. It has three parts:

1. **The inbox**: the bell in the top bar and a full page, where each person reads and clears their own notifications.
2. **Delivery**: In app, Email and Handheld. Today only In app works.
3. **The rules**: Settings › Notifications (who is told about what), which is already live, plus a small personal choice for each person.

A notification that is created but never seen, or sent twice, or sent to the wrong person, is worse than none. So this plan covers the whole path: an event happens → the rule picks people and channels → a row is stored → the person sees it → it is marked read.

## 2. Where we are

| Area | Today |
| --- | --- |
| Bell in the top bar | [TopBar.tsx](../../apps/web/src/components/shell/TopBar.tsx) is a **mock**: it always says "4 unread" and shows two fixed lines (an audit link and a watchlist hit). It never calls the server. |
| Web API | **None.** No `/api/notifications` route exists. Nobody can read, count or clear a notification. |
| Stored rows | `app.notifications` has **1,750 rows for 11 people, 0 read** (mostly test runs). Every row is channel `in_app`. 15 kinds of event, all with a `link` in the payload except `device_enrol_pending`. |
| Writing | One function, `notify()` in [missing-engine.ts](../../apps/api/src/lib/missing-engine.ts), called from 27 places (Missing, Operations, Devices, Users, Reports, Settings). It reads **only the In app switch**, and adds people of the roles chosen in Settings. It never creates an Email or Handheld row. |
| Event catalogue | `notification_events` lists 17 events. Three events are sent but **not in the list** (`transfer_dispatched`, `restore_requested`, `webhook_paused`), so they cannot be switched off. Two listed events are **never sent**: `audit_submitted` and `audit_rejected` (the audit review flow does not call `notify`), though the design names "Audit waiting for approval" as a main alert. |
| Email | No mail sender, no mail library, no server setting. The Email column saves and does nothing; the page says so. |
| Handheld | No notification endpoint in the handheld API; the app cannot fetch any. The Handheld column saves and does nothing. |
| Repeats | No guard against the same alert twice. Reminder jobs (maintenance, check-outs, offline handhelds) run hourly or every 5 minutes and each decides for itself. |
| Personal choice | None. Everyone gets what the company rule says. |
| Housekeeping | Nothing removes old notifications; the retention job does not cover them. |
| Settings page | Live ([NotificationsSection.tsx](../../apps/web/src/pages/settings/NotificationsSection.tsx)): grid of events with In app, Email, Handheld, and extra roles. Email and Handheld are shown disabled with "not available yet". |

## 3. Scope

| In | Not in |
| --- | --- |
| Bell: real unread count, latest items, mark read, open the linked page, "Mark all read", "See all" | Browser push (the OS pop-up) and sound |
| Full page `/notifications`: filter (All / Unread, by area), page through, mark read or unread, clear | A chat or comment system |
| Every event in the catalogue is really sent, and every event sent is in the catalogue | New business flows invented only to have something to notify |
| Rules obeyed: In app, Email, Handheld per event, extra roles, branch limit | Per-user custom rules for each event beyond the single choice in 4.6 |
| Email: sender with a retry queue, behind one server setting, working the day a mail server is given | Choosing or hosting a mail service (question 1) |
| Handheld: the app fetches its notifications on sync (pull), with read marking | Push through a phone service (question 2) |
| No duplicates: one alert per person per event per thing, with a quiet period | |
| Live refresh of the count and list (every 30 seconds while visible) | Live push (server-sent events); can be added later without changes here |
| Housekeeping: old notifications removed by the daily job | |
| Settings › Notifications: Email and Handheld become real switches when delivery exists, with a "last sent" health line | |

## 4. Rules

### 4.1 Who sees what

- Everyone signed in sees **only their own** notifications. No permission is needed to read or clear your own; no one can read another person's. An administrator cannot read other people's inboxes.
- Choosing who is told is `settings.manage` (Company Admin), as built.
- A link in a notification opens a page that applies the normal permission and branch checks. The notification itself never grants access, and the text never contains anything the person could not already see (no secrets, no values for people who cannot view values).

### 4.2 How a notification is made

One function, used everywhere. Given an event, people and text, it:

1. Looks up the company rule for the event (In app, Email, Handheld, extra roles). **An event with no rule row uses the event's own default** (stored with the event), not "everything on".
2. Builds the recipient list: the people the code names, plus people of the chosen roles (limited to the asset's branch when the event names one), minus anyone **not active**, minus the person who caused the event unless the event says otherwise (for example "your report is ready" goes to its maker).
3. Removes anyone who has switched this channel off for themselves (4.6), except events marked **required**.
4. Writes **one row per person per channel**. In app rows are created already "sent". Email and Handheld rows start waiting (`sent_at` empty) for the sender.
5. Does it in the **same transaction** as the thing that happened, so a rolled-back action never leaves a notification, and a notification is never lost.

### 4.3 No duplicates

- Each notification has a **dedupe key** (event + thing + day or state, for example `maintenance_due:<visit>:<due date>`). A second one with the same key for the same person and channel is skipped.
- Reminders repeat only on a stated rhythm: overdue check-outs once a day, silent handheld once until it returns, maintenance due once when it comes due and once when overdue.
- A job that runs twice, or two servers running the same job, cannot produce two alerts (the key is unique in the database).

### 4.4 Read, unread, clear

- Opening the list does not mark anything read. **Clicking an item** marks it read and opens its link. "Mark all read" marks all. A person can mark an item unread again.
- "Clear" removes it from the person's view (kept in the database until housekeeping). Clearing is per person.
- The count shown is **unread, not cleared, In app**, up to 99 ("99+").
- Things the person has since dealt with (for example a write-off already decided by someone else) stay in the list but the link opens the current state; no special handling.

### 4.5 Channels

- **In app**: immediate; shown in the bell and page.
- **Email**: queued, sent by a job in batches, tried up to 5 times (waits of 1, 5, 30 minutes, 2 hours), then marked failed with the reason. Goes only to the person's own email address on file. Plain text with a link; no attachments; no values or tag numbers beyond what the title carries. Never sent to disabled users or to the invited-but-not-accepted.
- **Handheld**: the handheld app **fetches** waiting notifications with its normal sync (and when it signs in), and marks them delivered. They show on the device's notification list. Only events that make sense on a handheld are offered (audit tasks, transfers to receive, watchlist hits).
- A channel that has no working sender (no mail server, no handheld version that fetches) is shown to the administrator as **"Not set up"**, and a choice made for it is kept but nothing is promised.

### 4.6 Personal choice

- On the full page: "Email me about" and "Tell me on my handheld about", one switch per event the person can receive. Defaults follow the company rule. A person can turn their own Email or Handheld **off**; they cannot turn on a channel the company has off.
- **In app cannot be turned off** for events marked required (approvals waiting for them, security events). Others can be muted in app.
- Stored per person and event; no permission needed for your own.

### 4.7 Housekeeping

- Daily: delete read notifications older than **90 days** and any older than **12 months**; delete failed email rows after 30 days. Retention follows the company setting if one is added (question 5).
- The activity log is not affected; it is the record. Notifications are convenience.

## 5. Events: what exists and what to add

Catalogue (`notification_events`) gets two new columns: `required` (cannot be muted in app) and `default_channels`. Every event also gets a **link rule** so no row is without a way to act.

| Event | Sent today? | Usual people | Change |
| --- | --- | --- | --- |
| asset_missing, watchlist_hit, writeoff_requested | Yes | Branch managers, watchers, approvers | Add dedupe key; keep links |
| audit_submitted, audit_rejected | **No** | Branch manager of that branch; the auditor | **Send them** from the audit review flow (submit, reject) with a link to the audit |
| transfer_requested, transfer_dispatched, transfer_received | Yes (`transfer_dispatched` not listed) | Approvers; receiving branch; sending branch | **Add `transfer_dispatched` to the catalogue** |
| checkout_overdue, checkout_damaged, clearance_reminder, maintenance_due, disposal_requested | Yes | Holder and branch managers; approvers | Dedupe keys as in 4.3 |
| device_enrol_pending, device_offline | Yes | People who manage devices | `device_enrol_pending` gets a link to the device |
| invite_accepted, user_reset_requested | Yes | People who manage users | None |
| report.ready | Yes | The person who asked | None |
| restore_requested, webhook_paused | Yes (not listed) | Other restore admins; integration managers | **Add to the catalogue**, marked required |
| **audit_overdue** | New | Assigned auditor, branch manager | Daily job over audit tasks past their due date (design shows this event) |
| **user_locked** | New | People who manage users | When the sign-in lock rule locks someone (design shows this event) |
| **export_failed** | New | The person who asked | When a requested export or report fails today it only shows in the list |

Rule for adding any event later: it must be in the catalogue, have a sender that really calls it, a link, a dedupe key and a test.

## 6. Data (migration 0042)

Changes to `app.notifications` (keeps its existing columns and index):
- `dedupe_key text` with a unique index on `(user_id, channel, dedupe_key)` where the key is not null.
- `link text` (copied out of the payload so the list needs no JSON reading); `area text` (module, for filtering).
- `cleared_at timestamptz`.
- For delivery: `attempts smallint default 0`, `last_attempt_at`, `error text`, `delivered_at` (handheld).
- Indexes: `(user_id, channel, created_at desc) where cleared_at is null`; `(channel, sent_at) where sent_at is null` for the sender job.
- Row security stays as is; routes add `user_id = <the signed-in person>`.

Changes to `app.notification_events`: `required boolean`, `default_in_app`, `default_email`, `default_handheld`. New rows for the events in section 5.

New table `app.notification_preferences` (std, company_id, user_id, event_key, email boolean, handheld boolean, in_app boolean; unique (user_id, event_key)).

New table `app.email_settings`? **No**: the mail server (host, user, password) lives in server settings, not the database. The Settings › Integrations "Email delivery" card shows the provider name and a real **Send test email to me** once a server is configured.

## 7. API

All under the signed-in session; "mine" means the signed-in person.

| Route | Purpose |
| --- | --- |
| `GET /api/notifications?state=all|unread&area=&page=` | My In app notifications, newest first, with `link`, `area`, `readAt`. 20 per page. |
| `GET /api/notifications/summary` | `{ unread, byArea }` for the bell. Cheap; polled every 30 s. |
| `POST /api/notifications/:id/read`, `/unread`, `/clear` | One of mine. Another person's id returns 404. |
| `POST /api/notifications/read-all` | Marks my unread as read (optionally for one area). |
| `GET/PUT /api/notifications/preferences` | My personal choices (4.6), with what the company allows. |
| `GET /api/handheld/notifications?since=` | Waiting handheld notifications for the signed-in handheld user, in sync. |
| `POST /api/handheld/notifications/ack` | Mark delivered or read. |
| `GET /api/settings/notifications` (exists) | Adds per event: `required`, last sent, last failure, and channel health ("Not set up" / "Working"). |
| `POST /api/settings/notifications/test` | Admin sends themselves a test in each working channel. |

Changed code: `notify()` moves to its own file (`lib/notify.ts`) with the rules in 4.2–4.3; the 27 callers keep their call shape and add a `dedupeKey` where a repeat is possible. `jobs.ts` gains the email sender (every minute), the audit-overdue job (daily), and housekeeping (daily).

## 8. Web

- **Bell** (TopBar): real unread count in the label ("Notifications, 3 unread"); popover lists the latest 8 with title, line, time ("5 min ago"), area icon, and unread dot; click opens the link and marks read; footer: "Mark all read" and "See all". Empty state: "You're all caught up." Loading and error states. Count refreshes every 30 s while the tab is visible and when the popover opens.
- **Page `/notifications`** (opened from the bell footer and the user menu; not a sidebar module): tabs All / Unread; area filter chips; list with read toggle and clear; paging; "Notification settings" tab for personal choices (4.6) with the company's rules shown read-only beside them. Keyboard and screen-reader friendly (list roles, status for count changes, focus returns to the bell on close).
- **Settings › Notifications** (exists): Email and Handheld switches become live per channel when that channel is set up; show "Last sent" and any recent failures; **Send me a test** button; mark required events with a lock and explain.
- Time shown in the company time zone and date format (from Settings).
- No "Sample data" labels; the mock in TopBar is removed.

## 9. Build order

1. Migration 0042 (columns, indexes, preferences, catalogue rows); move `notify()` to `lib/notify.ts` with dedupe keys and event defaults; add dedupe keys to the existing callers.
2. Send the missing events: `audit_submitted`, `audit_rejected`; new `audit_overdue` job, `user_locked`, `export_failed`; add `transfer_dispatched`, `restore_requested`, `webhook_paused` to the catalogue.
3. Notifications API (list, summary, read, unread, clear, read-all, preferences).
4. Web: bell, `/notifications` page, personal choices.
5. Email sender (queue, retry, failure reason), server settings, test email; Settings page health line and test button.
6. Handheld fetch and ack endpoints, document in HANDHELD-API.md.
7. Housekeeping job; tests; docs (DATABASE.md §15, this plan marked built with honest limits).

## 10. Tests

- **Rules:** an event with In app off writes nothing; extra roles are told; branch limit respected; disabled and not-yet-accepted users skipped; the person who caused the event is skipped unless it is theirs; a required event cannot be muted; personal Email-off respected; company-off cannot be turned on by a person.
- **Duplicates:** the same event twice (and two simultaneous calls) writes one row; a reminder job run twice writes one.
- **Same transaction:** an action that fails after notifying leaves no notification.
- **Privacy:** person A cannot list, read, clear or count person B's notifications (404, not 403); another company's rows are invisible.
- **Inbox:** list paging and filters; count matches the list; read, unread, clear, read-all; count caps at 99+.
- **Every catalogue event is sent by its real action** (one test per event through the real route or job), and every event sent is in the catalogue (a test lists sent keys against the table).
- **Email:** with a fake mail server, the right person receives plain text with a link and no extra data; failures retry on the stated schedule and end as failed with a reason; disabled users get nothing.
- **Handheld:** fetch returns only that user's waiting items; ack marks them; a second fetch does not repeat them.
- **Housekeeping:** old read rows go, recent and unread stay.
- **Agreement:** the bell count equals the page's unread number and the database count.
- **Browser:** bell shows the real count and opens the linked page; read on click; mark all read; page filters; personal choices save; Settings grid still saves; narrow-screen and accessibility checks; no "Sample data". Tests create and remove their own notifications and restore any rule they change.

## 11. Honest limits to expect

- Without a mail server nothing is emailed; the page will say "Not set up".
- Handheld delivery is by fetching during sync, not an instant push; an offline device sees items when it next syncs.
- A notification is a prompt, not a record: use the activity log for what happened.

## 12. Questions (with recommendations)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Is there a mail service (SMTP) to send through, and what address should mail come from? | Build the sender now behind server settings, so it works the day you provide one. Until then Email stays "Not set up". |
| 2 | Handheld: instant push through a phone service, or fetch on sync? | **Fetch on sync** now (no outside service, works offline-first). Add push later without changing the data. |
| 3 | Can people mute In app alerts? | Yes for informational events; **not** for required ones (approvals waiting for them, security). |
| 4 | Should there be a daily email digest instead of one email per event? | **Not now.** One email per event with the quiet-period rules; revisit if volume is high. |
| 5 | Keep notifications 90 days (read) and 12 months at most? Make it a company setting? | 90 days / 12 months, fixed for now; add to Data and backups only if asked. |
| 6 | Add the three new events (audit overdue, user locked, export failed)? | **Yes**: the design names the first two and the third closes a silent failure. |
| 7 | The 1,750 existing notifications are mostly test data. Clear them before release? | Yes, a one-off clean of the dev database after the build; no clean on a real company. |
| 8 | Should the page replace or sit beside the Activity log? | **Beside.** Notifications are mine and temporary; the Activity log is the company's permanent record. |
| 9 | Uncommitted Users and Settings work | Commit it first so Notifications changes stay separate. |

## 13. Built

Done:
- **Inbox:** the bell shows the real unread count ("99+" above 99), the latest 8, reads an item on click and opens its link, "Mark all read", "See all". It reloads every 30 seconds while the tab is visible and straight after a change. The page `/notifications` has All and Unread tabs, area filters, mark read or unread, clear, paging, and a "My choices" tab. Everyone sees only their own notifications; another person's id answers 404.
- **Rules:** one function (`apps/api/src/lib/notify.ts`) applies the company rule (an event with no rule uses its own defaults), the extra roles with the branch limit, inactive people skipped, the person who caused the event skipped where the code says so, and each person's own choices. Required events cannot be muted in the app. It runs inside the caller's transaction, so a rolled-back action leaves nothing.
- **No repeats:** a dedupe key per person, channel and thing, enforced by the database, so two servers or two simultaneous calls give one row.
- **Events:** 23 events, all sent by real code. Newly sent: audit submitted (to people who can approve, not the counter), audit rejected (to the counter, with the reason), audit overdue (daily), user locked out, export failed. Added to the list: transfer sent, restore requested, webhook paused.
- **Email:** a sender job (every minute) with retries after 1, 5, 30 and 120 minutes, then marked failed with the reason. It works when `SMTP_HOST` and `MAIL_FROM` are set (see `apps/api/.env.example`). Plain text with a link only.
- **Handheld:** `GET /api/handheld/notifications` and `POST …/ack` (see HANDHELD-API.md §7.1).
- **Settings › Notifications:** real channel status, required marks, "last sent", a handheld choice only for events that suit one, and "Send me a test".
- **Housekeeping:** the daily job removes old notifications.

Migrations: 0042 (inbox, delivery queue, events, preferences, cleanup functions) and 0043 (a plain `updated_at` trigger for the preferences table). Tests: `apps/api/tests/notifications.test.ts` (9), `apps/web/tests/e2e/22-notifications.spec.ts` (4), and the Settings spec updated. The 2,328 test notifications in the dev database were removed once the build was done.

Not covered, honestly:
- **No mail server is configured here**, so email delivery is tested against a fake transport only. It has not been tried against a real SMTP server.
- **Handheld delivery** is tested at the API only; the handheld app itself has not been changed to fetch or show them.
- **Real-action coverage:** the lock-out and restore alerts and the daily overdue job are tested through their real actions; the other events are checked to be sent by name (the code and the list agree) and by the earlier module tests that run them, but there is not one dedicated test per event.
- Notifications are not live-pushed; the bell reloads every 30 seconds.
- Retention for notifications is fixed (90 days read, 12 months any), not a setting.
- Times in the list are relative ("5 min ago") and do not yet use the company date format.
