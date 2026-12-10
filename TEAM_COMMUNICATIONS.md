# Product OS v0.47.1 — team conversations and connected work

Date: **10 December 2026**. This increment adds native team communication around existing work, completes specialist-record navigation and preserves the approved design and compact workbook workflows.

## Implementation simplification in v0.47.1

Ponytail's behavior-preserving simplification pass was kept separate from the feature release. It makes the existing flows easier to maintain without changing their UI, endpoints, validation or data model.

- Six manually maintained route/type mappings became two authoritative definitions with derived indexes. Unknown/prototype keys and the existing SQL ordering remain guarded.
- Six conversation state-update paths now use one local scope/record guard; the unused operation scope wrapper was removed.
- Email verification and preference changes share one cancellation, busy-state, error and cleanup lifecycle.
- Conversation snapshot reads, send responses, idempotency hashes and cursor comparisons share the existing logic instead of repeating it.
- The preference service with one consumer was removed; the controller retains its read logic and all three mutations share the same user-row lock.
- The delivery worker expresses queuing, claiming, eligibility and delivery as named steps. Its unused eager user lookup was removed; the current recipient access check remains before sending.

No dependencies, features or database migrations were added by this pass. Existing tests were left unchanged. API/web builds, 229 Jest tests and all 654 API/link checks passed again on the simplified code; browser results are recorded in the verification table below. The 29-check migration rehearsal belongs to the unchanged v0.47 schema.

## Everyday flow

Open **My Work → Conversations**, select the product and start a topic. Add an optional shared requirement, task, release or feedback link. Write a plain-text message and select teammates under the optional mention control. Topics are visible to everyone in the workspace; the interface says this before posting.

The topic author follows replies automatically. A first reply follows the topic unless the person has explicitly unfollowed it. Reading alone does not subscribe anyone. Named mentions notify the selected current members; other replies notify current followers. Senders do not receive their own notifications. The creator or an Owner/Admin can resolve and reopen a topic; Viewers can read, follow and mark messages read.

Topics are paginated in groups of 25; message history and incremental updates use pages of 50. Polling runs while the panel is visible, prevents overlapping requests and stops when the view unmounts. Failed sends retain the draft and reuse a client ID, so retrying a committed response that was lost does not create another message, notification or audit entry. The same server rules protect concurrent API callers.

Notifications and email links open the authorised destination's actual product and record after sign-in. Invalid or ambiguous URL selectors are rejected. The API checks current organisation membership and record access rather than trusting a product or title supplied in a link.

## Connected work

Analysis register entries, test cases, benefits, evidence, UAT cycles and deployments now retain the appropriate destination and focus. Test executions open their parent test case. Evidence inherits the visibility of its linked task, including lists, totals, verification, notifications and initiative views. Exact evidence reads remain possible beyond the ordinary list limit. Inaccessible or malformed cross-organisation parent relationships do not expose nested titles or measurements.

The existing requirement **Problem** and action-point **Start date** template columns remain. Completing all shared action points under a requirement still prepares one release draft without automatically shipping it. Requirements, requests, release-linked work and My Work retain their existing flows.

## Email behavior

Email is off by default, per user and workspace. The Notifications page contains one expandable preference section. A user verifies the email address already attached to their account with a six-digit code, then explicitly enables important updates. Verification alone does not enable mail.

Verification lasts 15 minutes, permits five failed attempts and limits sends to one per minute and three per hour. Only a keyed hash is stored. The recipient cannot be overridden in the request. Preference and verification changes are audited.

Email covers actual assignments, approval requests/decisions, mentions and followed replies. The generic notification creation endpoint reserves these event types for their real server-side workflows. An arbitrary custom notification cannot impersonate a mention or assignment to trigger email.

Emails contain a generic update notice and an authenticated application link, without work titles, message text or attachments. Old, already-read or no-longer-accessible updates are suppressed. Delivery rechecks membership, verification, preference, current target visibility and reply-following before a send. Turning email off cancels pending work.

The PostgreSQL outbox uses exclusive leases and a frozen payload/idempotency key across retries. It records provider acceptance separately from retry/failure state, retries temporary/rate-limit failures with backoff and stops after five attempts or 23 hours. An expired worker lease can be recovered. UTC-normalised SQL comparisons prevent database session timezones from prematurely reclaiming leases or retries. Accepted mail is not resent; provider acceptance does not prove inbox receipt.

Request-triggered work runs after a successful mutation using Vercel `waitUntil`. A separate recurring worker is required to recover deliveries when nobody is using the app. The endpoint processes at most ten jobs in a bounded invocation; monitor backlog and increase runner capacity if volume demands it. These are reliability controls, not a measured throughput claim.

## Enable email in the live environment

The code is deployable with email disabled. Configuration belongs in the **product-os API project**, not the web project or any `NEXT_PUBLIC_*` setting.

| Setting | Required value |
| --- | --- |
| `RESEND_API_KEY` | A server-only Resend sending key for the intended verified domain |
| `NOTIFICATION_FROM` | A verified bare sender address, for example `updates@your-domain.example` |
| `APP_PUBLIC_URL` | The trusted HTTPS web origin, currently `https://project-os-rust-kappa.vercel.app/` |
| `CRON_SECRET` | A separate random job secret of at least 32 characters |
| `NOTIFICATION_DELIVERY_INTERVAL_MINUTES` | The observed recurring-job interval, an integer from 1 to 15; use 5 minutes initially |

Enter credentials directly into the hosting provider's protected environment settings. Do not put them into chat, Git, browser configuration or a query string.

Configure a recurring authenticated GET or POST to:

```text
https://product-os-alpha.vercel.app/api/internal/notifications/deliver
Authorization: Bearer <CRON_SECRET>
```

Use the platform's native scheduled job if the account supports the required cadence. For a Vercel plan that supports it, add this API-root configuration and deploy it:

```json
{
  "crons": [
    { "path": "/api/internal/notifications/deliver", "schedule": "*/5 * * * *" }
  ]
}
```

If the hosting plan only permits daily jobs, use an external authenticated scheduler instead. A daily job is not sufficient for the 23-hour retry window. No daily fallback is shipped as a substitute, and no paid service or plan upgrade was provisioned in this increment.

First configure the job and secret, leaving the interval unset. Observe authenticated scheduled calls returning HTTP 200 with `ready: false`; this proves routing and authorisation while delivery remains disabled. Then set the sender/key/origin and the observed interval, redeploy, and confirm `ready: true`. Finally, use an authorised test account to verify its address and opt in. Review delivery state in Notifications and confirm a real message reaches the intended inbox. The interval setting declares an operator-verified schedule; it does not create or monitor that schedule automatically.

## Migration and deployment order

Apply the additive migration `20261210090000_team_communications` with `npm run db:deploy`. It adds conversations/messages/participants, email preferences/verification/delivery, optional email verification state and optional notification source-message references. There are 22 migrations in the chain. It does not delete existing work or require existing users to opt in.

Build and validate both projects. Stage the production API with migrations, check readiness and protected routes, promote it, then promote the tested web build. Existing email-less installations remain usable. Rolling the application back does not require dropping the additive tables.

## Main files

| Area | Files |
| --- | --- |
| Conversation API | `src/conversations/*` |
| Delivery and preferences | `src/notification-delivery/*`; notification access/controller/spec files |
| Database | `prisma/schema.prisma`; `prisma/migrations/20261210090000_team_communications/migration.sql` |
| Conversation/preferences UI | `apps/web/components/ConversationsPanel.tsx`, `NotificationPreferences.tsx`, `Workspace.tsx`, shared stylesheet |
| Destination mapping and URL validation | `apps/web/lib/work-links.ts`, `workspace-link.ts`; My Work/Notifications and specialist panels |
| Specialist access | Evidence access/controller, analysis-register/delivery controllers and deployment release reads |
| New integration/browser checks | `test/conversations.integration.mjs`, `notification-delivery.integration.mjs`, `notification-integrity.integration.mjs`, `record-links.integration.mjs`, `communications-browser.mjs` |
| Setup and release notes | Manifests/lockfiles, `.env.example`, README, API contract, next steps and this document |

## Verification record

Completed locally against the release source:

| Check | Result |
| --- | --- |
| API semantic TypeScript check and production build | Passed |
| Web semantic TypeScript check and production build | Passed |
| Jest | 27 suites / **229 tests passed** |
| Existing workbook, privacy, completion, release, feedback and My Work API regressions | **322 checks passed** |
| Specialist record links and URL parser | **131 checks passed** |
| Conversation API/PostgreSQL | **109 checks passed** |
| Notification event integrity | **37 checks passed** |
| Email verification, opt-in and outbox/API/PostgreSQL | **55 checks passed** |
| Existing Chromium workflow regression | **82 checks passed** |
| Communications Chromium workflow regression | **42 checks passed** |
| Existing v0.46 database upgrade from 21 to 22 migrations | **29 checks passed** |
| Source integrity | 142 TS/TSX files, 8 JSON files and 22 migration folders checked; passed |
| Whitespace check | Passed |

The API/link suites total **654 checks**. The browser suites total **124 checks**, including owner/contributor/viewer paths, a committed send with a lost response, deep links through sign-in, private records, mobile layout and existing workbook/release flows. No browser page errors were observed. The source verifier still notes two historical duplicate migration timestamp prefixes; all 22 complete migration directories applied in their established lexicographic order.

The separate upgrade rehearsal seeded 13 existing records across seven models on the v0.46 migration chain, applied the new migration, compared all old fields/counts, exercised all six new tables and checked constraints. Reapplying migrations was a no-op and preserved data. The reproducible script is `test/team-communications-upgrade.integration.mjs`; use a separate empty local test database, not the database for the normal integration suite or any live database.

Email lease/backoff checks ran with a non-UTC PostgreSQL session (`Africa/Lagos`). External-email calls use a capture/fake provider; no live email was sent by these tests. Provider acceptance and actual inbox delivery must be checked separately after configuration. Build/deployment IDs and the final production checks belong to the release pull request so that they refer to the commit actually published.

The production API's trusted application origin and a separate protected job secret have been configured. The provider key, verified sender and recurring runner are still unconfigured, so production email remains unavailable and opt-in stays disabled.

## Boundaries and next step

Live email activation still requires verified provider/sender configuration and a functioning recurring delivery job. This release implements native product conversations, not Microsoft Teams integration or private direct messages. Existing task comments remain attached to their tasks. No attachments, presence indicators or typing indicators are introduced.

The next implementation priority after mail activation is account/session recovery and secure cookie sessions. The broader application is still evolving; this release is not a claim that every historical production gap has been resolved.

## Provider references

- Vercel background work: https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package
- Vercel scheduled jobs: https://vercel.com/docs/cron-jobs and https://vercel.com/docs/cron-jobs/usage-and-pricing
- Resend idempotency: https://resend.com/docs/dashboard/emails/idempotency-keys
