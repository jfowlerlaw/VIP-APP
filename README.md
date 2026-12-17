# Just Call Moe VIP Portal Beta

This folder contains a mobile-first Just Call Moe VIP client portal and an admin dashboard. The static prototype still works, and `server.mjs` adds the first beta layer: persisted VIP records, claim-code login, admin authentication, CSV import, event link management, and concierge requests.

## Local Beta Test

1. Copy `.env.example` to `.env` and change `VIP_ADMIN_PASSWORD`.
2. Install dependencies and start the beta server (Node.js 24):

```sh
npm ci
node server.mjs
```

3. Open the member app at `http://127.0.0.1:8787/index.html`.
4. Open the admin dashboard at `http://127.0.0.1:8787/admin.html`.

For local testing, claim codes are shown in the member app after a matching VIP record is found. Set `VIP_SHOW_CODES=false` when you are ready to test real email delivery.

## iOS TestFlight Build

Capacitor wraps the web app in a native iOS project at `ios/App`. The native app uses the built files in `dist/client`, and API calls from the iPhone shell point to the live Render backend at `https://vip-app-091y.onrender.com`.

Common commands:

```sh
npm run build
npm run cap:sync
npm run cap:open:ios
```

Use `npm run cap:sync` any time the web app changes before building in Xcode. Use `npm run cap:open:ios` to open the generated app in Xcode for simulator, device, archive, and TestFlight work.

## Push Notification Setup

The member app has a guarded Profile setting for push notifications. In a regular browser it stays disabled. In the iPhone app it requests permission, receives the native device token, and saves that token to the beta server.

Push setup has a few pieces:

1. Install the Capacitor push plugin after npm has internet access:

```sh
npm install
npm run cap:sync
```

2. In Xcode, open `ios/App`, select the App target, then enable **Signing & Capabilities > Push Notifications**.
3. Run the latest `supabase/schema.sql` in Supabase so the `vip_push_tokens` table exists.
4. Build to a real iPhone or TestFlight. Push permission and device-token registration cannot be fully tested in the desktop browser.

5. Add the APNs values below to Render, then redeploy the service:

```sh
APNS_TEAM_ID=your-apple-team-id
APNS_KEY_ID=your-apns-key-id
APNS_BUNDLE_ID=com.justcallmoe.vipapp
APNS_ENV=sandbox
APNS_PRIVATE_KEY_PATH=/etc/secrets/AuthKey_YOURKEYID.p8
```

Use `APNS_ENV=sandbox` for builds run directly from Xcode. Switch it to `production` for TestFlight and App Store builds. If you paste the key into an environment variable instead of using a Render secret file, use `APNS_PRIVATE_KEY` with the `.p8` contents and escaped `\n` line breaks.

After at least one iPhone has enabled push notifications, open the admin dashboard's **Notifications** section to confirm APNs setup, see registered devices, and send a test push.

## Current Beta Flow

- Members sign in with email plus last name, then receive a verification code.
- Members stay signed in on the same device for about 90 days unless they log out.
- Admins sign in with `VIP_ADMIN_PASSWORD`.
- Admins can add VIPs, import CSV rows, publish event links, manage member perks, and review concierge requests.
- In Admin > Members, the pencil button edits a VIP's first and last name. **Update name on VIP card** also replaces the printed card name; leave it unchecked to keep a customized card name. Last-name corrections apply to future sign-ins, while existing sessions stay signed in. No database migration is required.
- Member card names and concierge requests persist in Supabase when configured, otherwise in `data/vip-db.json`.
- Verification codes and concierge requests submit through the beta server. When SendGrid is configured, verification codes email the VIP and concierge requests email `vip@justcallmoe.com` without opening the user's mail app.
- Set `SENDGRID_API_KEY`, `VIP_FROM_EMAIL`, and `VIP_REQUEST_EMAIL` in `.env` to turn on automatic email delivery.
- In Render, set `VIP_SHOW_CODES=false` once `SENDGRID_API_KEY` is configured so real testers receive emailed random codes instead of seeing the beta code on screen.
- The iPhone app can register push-notification device tokens once the native plugin, Xcode capability, and `vip_push_tokens` Supabase table are set up. Admins can send a single-device test push, broadcast to every registered iPhone, and delete stale push devices from the Notifications section after APNs is configured.

## Beta Reliability And Feedback

Startup waits for the member session before showing either the card or sign-in. API requests time out after 20 seconds. Connection and server errors show a **Try Again** screen without deleting the saved sign-in; a confirmed expired session returns to login. Reconnecting to the internet also retries a failed startup. Submitted forms are never automatically resent after a timeout.

Help includes **App feedback / bug report**. These reports include the installed app version, build, platform, and OS version in both the VIP desk email and the saved admin request. Other request categories stay unchanged. Reports do not include a device identifier. No database migration is needed for this update.

Profile displays the installed iPhone app's actual version and build from Xcode, not a manually maintained web version. The browser displays **Web portal**. Run `npm run cap:sync` and publish a new iOS build to deliver these changes to TestFlight testers.

Icons are bundled locally in `assets/lucide.min.js` (Lucide 1.61.0, with attribution in `assets/lucide.LICENSE`), so app startup no longer depends on an external icon CDN. Run `npm test` for startup recovery, timeout, feedback, inbox, and event checks.

## Supabase Database Setup

The app can use Supabase/Postgres for beta data without changing the frontend. If `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are present in `.env`, the server uses Supabase. If they are blank, it falls back to the local JSON file.

1. Create a Supabase project.
2. Open the Supabase SQL Editor.
3. Run the SQL in `supabase/schema.sql`.
4. In Supabase, copy your project URL and a backend secret key.
5. Add these to `.env`:

```sh
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SECRET_KEY=your-backend-secret-key
```

Keep `SUPABASE_SECRET_KEY` server-side only. Do not paste it into browser code, GitHub, or a public document.

For Render, add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` as environment variables on the web service. They are listed in `render.yaml` as `sync: false` so the real values stay out of GitHub.

For existing Supabase projects that only need the new perks table, run `supabase/add_vip_perks.sql` in the SQL Editor.

To import the existing VIP Google Sheet, export the sheet as CSV and upload it from the admin dashboard import panel. The most important columns are:

- `first_name`
- `last_name`
- `email`
- `city`
- `status`

Optional helpful columns are `id`, `name`, `card_name`, `phone`, `member_id`, and `joined`. If the sheet does not already have IDs, Supabase will generate them. If `name` and `card_name` are blank, Supabase will build them from `first_name` and `last_name`.

The admin importer also accepts common name-header variations such as `First`, `Last`, `First Name`, and `Last Name`.

Persistent member login uses the `vip_member_sessions` table in `supabase/schema.sql`. Existing Supabase projects can rerun the schema safely because the table and indexes use `if not exists`.

Example:

```csv
first_name,last_name,city,email,status
Taylor,Brooks,Orlando,taylor@example.com,Unclaimed
Morgan,Lee,Tampa,morgan@example.com,Unclaimed
```

## Next Production Step

### Inbox, Event Details, And Interactive Card

Before deploying this update, run `supabase/add_inbox_and_event_details.sql` in the Supabase SQL editor. It adds event start/end times and addresses, saved announcements, and per-member read receipts. The full `supabase/schema.sql` also includes these additions for new installations. Existing event listings remain intact.

In Admin > Notifications, **Publish Announcement** saves a message to all member inboxes and sends an APNs alert to enabled iPhones when configured. Members without push permissions still receive the inbox message. Test pushes are saved only to the selected member's inbox. Old pushes sent before this update cannot be recovered.

**Open from announcement** defaults to **No button** for both announcements and test pushes. Choose Events, Perks, VIP card, or Help form to add a shortcut button. Existing messages keep their original buttons. Before deploying this option to an existing Supabase project, run `supabase/allow_announcements_without_buttons.sql`; the full schema already includes this change. The existing member app can display messages without buttons, so this feature does not require a new iPhone build.

The member inbox opens from the **Inbox** tab in the bottom navigation. A badge on its icon shows unread messages (99+ for larger counts) and disappears when there are none. Opening a message marks it read; **Mark all read** clears the unread count. The inbox refreshes when opened, when the app returns to the foreground, or when a foreground push arrives. It shows the newest 200 announcements.

Members can use the trash icon beside a message and confirm **Delete** to remove it from their own inbox. Other members keep their copies. Deletions persist across devices and sign-ins, and deleting an unread message updates the badge. Before deploying this feature to an existing Supabase project, run `supabase/add_notification_deletion.sql`. Publish a new iOS build to deliver the delete controls to TestFlight users.

In Admin > Events, add or edit an image URL, venue, street address, and start/end times. Date/time fields use the admin browser's displayed time zone; the server stores the exact UTC times. Confirmed times enable an **Add to Calendar** link, which exports a standard `.ics` file. Unconfirmed events keep their date label without guessing a year or duration for a calendar entry. Directions open the venue address in Maps on iPhone or Google Maps on the web.

The VIP card responds to pointer/touch movement and taps. On supported phones, tapping the card requests orientation permission and then enables the tilt effect. Touch interaction still works if permission is declined or unavailable. Reduced-motion preferences disable the effect.

Run `npm test` for isolated local API, inbox authorization, and calendar export checks. Run `npm run cap:sync` before opening or archiving the updated iPhone build. Deploy the Render backend after applying the SQL update, then publish the new app build.

Before inviting a larger beta group, finish Supabase setup, import the VIP list, confirm verification-code login works, monitor concierge email delivery, and deploy the app to an HTTPS URL.

Files:

- `index.html` - clickable mobile portal mockup
- `styles.css` - responsive visual styling
- `app.js` - member app navigation and prototype interactions
- `server.mjs` - local beta server and API
- `database.mjs` - local JSON/Supabase database adapter
- `admin.html` - admin dashboard prototype
- `admin.css` - admin dashboard styling
- `admin.js` - admin dashboard interactions
- `.env.example` - local beta configuration template
- `supabase/schema.sql` - Supabase/Postgres table schema
- `PRODUCT_BRIEF.md` - MVP scope, admin needs, security notes, and build phases
- `assets/just-call-moe-vip-card.png` - VIP card graphic used in the prototype

## App Review Access

The iOS target is iPhone-only in Debug and Release. Run `npm run cap:sync` before archiving the next build.

In the Render service's Environment settings, set `VIP_REVIEW_CODE` to a new private six-digit code. Never commit the value or put it in the client app. Leave `NODE_ENV=production` and `VIP_SHOW_CODES=false`; the review code is independent of the development-code settings. Removing `VIP_REVIEW_CODE` disables reviewer sign-in and existing reviewer sessions. No database migration is needed.

Reviewer credentials:

- Email: `reviewer@moevip.example`
- Last name: `Review`
- Verification code: the private value of `VIP_REVIEW_CODE` from Render

This creates a marked sample VIP record with fictional details and its own inbox message. It has ordinary member permissions: it can see its own account and shared published content, not other members' records or admin data. It uses the real profile, inbox, support-request storage, push-registration, and deletion flows. Verification and support emails from this account are not sent. Email edits are restricted to addresses ending in `.example`, and both email-confirmation fields accept the private review code. Normal member authentication and email delivery are unchanged.

Deleting the sample account removes that record and its related app data. A subsequent sign-in using the reserved reviewer credentials provisions a new sample record with a new ID. Ordinary members are never automatically recreated after deletion.

In App Store Connect > App Review Information, enter the reserved email as the sign-in username. This app has no password field. If App Store Connect requires a password value, enter the same review code there and explain in Notes that it is entered as a verification code, not an app password. Put the private code and the following instructions in Notes, replacing the code placeholder before submission:

```text
Moe VIP uses email and last-name verification rather than passwords.

Email: reviewer@moevip.example
Last name: Review
Verification code: [private VIP_REVIEW_CODE from Render]

Enter the email and last name, tap Email Verification Code, then enter the code above. No access to an email inbox is required for this dedicated sample account. This account cannot access other VIP members' personal data or the admin dashboard.

The account is labeled App Review - Sample account. It uses the same member interface and account features as the live VIP service. Profile edits, inbox reads/deletions, help submissions, push registration, and account deletion use the normal app flows. The only email-delivery difference is that verification and support messages from the sample account are not emailed; support submissions are saved and clearly labeled as sample requests.

Use the same verification code above for account-deletion confirmation and in BOTH fields when confirming an email change. For an email-change test, use updated@moevip.example. For a help-form test, you may enter 4075550100 as the callback phone number.

Profile > Settings > Delete account permanently removes the sample account and related app records. Signing in again with the reserved email and last name creates a fresh sample account for further review. Other VIP members do not have this automatic recreation behavior.

The regular service verifies members using random codes emailed to their own addresses. Real member support requests are delivered to the VIP desk. Push notifications are optional and can be enabled under Profile > Settings.
```

## Event Expiration

Published events automatically disappear from the member Events list and home Upcoming Event when their confirmed end time passes. Date-only events remain through the end of that calendar day in the event's time zone (America/New_York by default), including daylight-saving changes. The app also removes expired cached events while open and refreshes listings when returning from the background.

Past events remain in the admin dashboard for reference, editing, or manual deletion. Rescheduling a past event to a future date makes it eligible to appear again. No database migration or scheduled cleanup job is required.

For date-only events, use an explicit year, such as `Oct 30, 2026`, `10/30/2026`, or `2026-10-30`. Legacy labels without a year use the first matching date on or after the event's creation date, so they do not roll forward every year. Unrecognized dates, TBD dates, and yearless legacy records without a creation date stay visible until given a confirmed date or hidden manually.

## Event Link Import

In Admin > Events > New Event, paste the event page into Event URL. The importer reads public Schema.org Event JSON-LD or microdata, with Open Graph/Twitter metadata as a fallback, and fills the available title, copy, image, date, venue, city, and address. An image preview appears beneath Photo URL. The download icon retries an import. Imported fields remain editable; existing drafts and manual edits are preserved. Changing the link clears only untouched auto-filled fields from the prior link. Nothing is published until Publish Event is selected.

An exact start time is imported when the page includes a valid timestamp with an explicit UTC offset. End is optional: it is imported only when supplied and after the start, never guessed. A known start can be saved with End blank; that event stays visible through the end of its calendar day. Date-only and offset-less schedules still require confirmation of exact times.

The importer also recognizes embedded ECHL-style game data (`game` / `data-game` JSON attributes), including Solar Bears news pages. It uses the directly linked game or a unique game matching the article headline's date (or the lead paragraph when the headline has no date). Duplicate game cards are deduplicated; unrelated, hidden, unpublished, and ambiguous games are ignored. The game's time zone determines its imported date, including UTC timestamps crossing midnight. Article publication dates are never treated as event schedules.

Pages requiring JavaScript, a login, or bot verification may need manual entry; Funny Bone blocked the automated test request. External images remain hosted at their original URLs and may stop working if the source removes them or blocks embedding.

Import requests require an admin session. Fetches accept only public HTTP(S) destinations, validate DNS and each redirect, pin approved DNS results to sockets, and bound response size and duration. Page scripts are not executed and cookies are not forwarded. The imported graphic URL is also checked for a public destination before being returned.

No SQL migration or new iPhone build is needed for this admin-only feature. Render must install dependencies before starting the server. The Blueprint uses `npm ci --omit=dev && node --check server.mjs`; use that Build Command for manually configured services too.

## Production Security

Public downloads are restricted to the app's entry pages, scripts, styles, and supported assets. Backend source, database snapshots, dotfiles, package metadata, and public-looking symlinks are not downloadable.

Production requires an explicitly configured `VIP_ADMIN_PASSWORD`, never logs that password, and uses Secure/HttpOnly session cookies. Admin logout revokes the server session immediately. Rotate the existing admin password in Render after deploying this update because earlier versions printed it into startup logs; never paste the password into chat or commit it.

Verification emails are limited to three sign-in requests per member in 15 minutes, including requests using different email casing or phone matching. Verified email changes start a new send allowance for the new inbox. Sign-in/sign-up lookups are limited to 120 requests per client in 15 minutes. Admin login allows ten consecutive attempts per client and 100 total attempts per 15 minutes; successful login resets that client's failure count. Legacy password login also has per-client and per-account limits. Rejected requests return HTTP 429 with Retry-After, and health checks and existing member sessions remain available.

Local connections ignore forwarded client-IP headers. Render uses the Cloudflare-overwritten client-IP header, with a conservative forwarded-address fallback. Other reverse-proxy deployments must set `VIP_TRUST_PROXY_HOPS` to the exact number of trusted hops and prevent direct access to the origin. These counters are in memory on the current single server; use a shared limiter store before scaling to multiple instances. Counters and admin sessions reset on restart; ordinary persisted member sessions remain valid.

The iOS security update uses Capacitor 8.7.0 in npm and Swift Package Manager, retaining iOS 15 support and the existing push plugin. The next release is 1.0.2, build 14. Run `npm run cap:sync` before archiving. Deploying Render alone cannot update the installed native framework; members need the new App Store build.

`npm test` includes regression checks for private files and symlinks, code-email limits, spoofed proxy headers, admin/password throttling, session revocation, production cookies, and credential logging. No SQL migration is needed for these fixes.

The remaining moderate runtime dependency advisories concern CSS selector parsing/serialization inside Cheerio's dependencies. Event import uses application-defined selector strings, not selectors supplied by event pages or users. Development-only tool dependencies also have advisories; they are excluded from Render with `--omit=dev` and are not shipped as JavaScript dependencies in the iOS app. Do not force-downgrade Cheerio or introduce incompatible major-version overrides merely to hide an audit warning.
