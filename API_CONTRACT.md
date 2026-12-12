# Product OS API contract

All routes are prefixed with `/api`. Organisation-scoped routes are protected by `OrganisationGuard`; authentication and protected internal job routes have their own authentication boundaries.

## Authentication boundary

Local bearer-token and Microsoft Entra authentication are implemented; see **Authentication** below. The organisation guard requires a verified identity. A caller-controlled user ID is never sufficient.

Clients also send `x-organisation-id` as a tenant selector. The server verifies a real
Membership row for the authenticated user before a handler runs; the header alone grants
no access.

## Routes

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/products` | List products in the verified organisation |
| POST | `/api/products` | Create product and audit event |
| GET | `/api/products/:productId/feedback` | List feedback for an organisation-owned product |
| POST | `/api/products/:productId/feedback` | Create feedback and audit event |
| PATCH | `/api/feedback/:feedbackId` | Update status, owner, severity or theme; audit before/after |

OWNER, ADMIN, PRODUCT_MANAGER and CONTRIBUTOR can write. VIEWER is read-only.
Payloads are validated with Zod. Mutation and audit insert run in one database transaction.

Example product payload: `{ "name": "Customer Portal", "description": "Self-service product" }`

Example feedback payload: `{ "text": "Large exports time out", "source": "Support", "severity": "HIGH" }`

Example update: `{ "status": "IN_PROGRESS", "owner": "Product Operations" }`

## Requirements & Backlog API — increment 3

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/products/:productId/requirements` | List requirements; optional `?status=DISCOVERY\|SCOPED\|IN_BUILD\|SHIPPED` |
| POST | `/api/products/:productId/requirements` | Create a requirement and audit event |
| GET | `/api/products/:productId/backlog` | Return unshipped requirements ordered by descending RICE score |
| PATCH | `/api/requirements/:requirementId` | Update requirement fields and audit before/after |

RICE score is calculated as `(reach × impact × confidence / 100) / effort` and rounded to one decimal place. Defaults match the current data model: reach 100, impact 1, confidence 50, effort 2. Effort must be greater than zero; confidence is constrained to 0–100; impact is constrained to 0–10.

A linked release must belong to the same product and organisation. A requirement is always scoped to the verified organisation and product. The backlog excludes `SHIPPED` items; the requirements list includes all statuses unless a status filter is supplied.

Example create payload:

```json
{
  "title": "Improve onboarding completion",
  "problem": "New users abandon the setup flow",
  "userStory": "As a new user, I want guided setup so I can complete onboarding",
  "acceptance": "A user can complete setup with a progress indicator",
  "reach": 500,
  "impact": 2,
  "confidence": 80,
  "effort": 4
}
```


## Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create a local account (12+ character password); returns a one-hour bearer token. |
| POST | `/api/auth/login` | Authenticate a local account; returns a one-hour bearer token. |
| GET | `/api/auth/me` | Return the authenticated profile. |
| POST | `/api/auth/link/microsoft` | Explicitly link an Entra identity to the current local account. |

For Microsoft Entra, the client obtains a v2 **API access token** through MSAL and sends it as `Authorization: Bearer <token>`. Both authentication methods must also provide `x-organisation-id` on organisation-scoped routes. A verified identity without an organisation Membership is denied. See AUTHENTICATION.md.


## Organisations
- `GET /api/organisations` — list memberships for the authenticated user.
- `POST /api/organisations` — create an organisation; creator becomes OWNER.
- `PATCH /api/organisations/:organisationId` — OWNER changes the name only; the stable organisation slug and existing projects remain unchanged. A matching membership is checked server-side and the change is audited.
- `POST /api/organisations/:organisationId/leave` — a non-OWNER member removes only their own membership. Work records are retained and the departure is audited; the OWNER cannot leave.

## Releases
- `GET /api/products/:productId/releases`
- `POST /api/products/:productId/releases` — creates the default release checklist.
- `GET /api/releases/:releaseId/readiness` — checklist completion and readiness.
- `PATCH /api/releases/:releaseId` — cannot mark READY while checklist items remain.
- `PATCH /api/releases/:releaseId/checks/:checkId`

## Metrics and overview
- `GET /api/products/:productId/metrics`
- `POST /api/products/:productId/metrics`
- `PATCH /api/metrics/:metricId`
- `GET /api/products/:productId/overview` — feedback, requirement, release, action-item and metric summaries.

## Audit
- `GET /api/audit?entityType=&entityId=&limit=`
- `GET /api/audit/:entityType/:entityId`

All organisation-scoped routes require a Bearer token and a valid `X-Organisation-Id` membership. Mutations require a writable membership role and create audit entries.

### Organisation members
- `GET /api/organisations/:organisationId/members`
- `POST /api/organisations/:organisationId/members` — adds an existing Product OS account by email. This is not yet an email invitation flow.
- `PATCH /api/organisations/:organisationId/members/:userId` — changes non-owner role. Only OWNER can promote to ADMIN.
- `DELETE /api/organisations/:organisationId/members/:userId` — removes a non-owner member.

### Identity and profile additions
- `GET /api/auth/me` — current authenticated profile.
- `POST /api/auth/link/microsoft` — explicitly links a Microsoft Entra access token to the currently authenticated local account; email must match. Microsoft sign-in no longer silently links an existing local account by email.


## Action items
- `GET /api/products/:productId/action-items?status=&priority=`
- `POST /api/products/:productId/action-items`
- `PATCH /api/action-items/:actionItemId`
- `DELETE /api/action-items/:actionItemId`

Action items can be assigned to an existing organisation member and linked to feedback, requirements or releases in the same product. All mutations are audited.

## Web client integration notes
The Next.js client calls the existing endpoints using `Authorization: Bearer <accessToken>` and `X-Organisation-Id: <selected organisation id>`. It uses `GET /auth/me`, `GET/POST /organisations`, `GET /products`, and the product-scoped feedback, requirements, action-items, releases, metrics, overview and audit endpoints. Organisation member management uses `/organisations/:organisationId/members`. JSON backup export is client-side and read-only; no import endpoint is exposed yet.
- `POST /api/releases/:releaseId/decisions` — append a GO, CONDITIONAL_GO or NO_GO decision with rationale and optional owner; records an audit event.


## Increment 8 additions
- `PATCH /api/products/:productId` — update product name and/or description.
- `GET /api/action-items/:actionItemId/comments` — list comments for an organisation-scoped action item.
- `POST /api/action-items/:actionItemId/comments` — add a comment (`body`, 1–5000 characters).
- `GET /api/metrics/:metricId/history` — retrieve KPI value snapshots in chronological order.

KPI creation records an initial snapshot. Updating the actual value records a new immutable snapshot. Changes to target/baseline without an actual-value change do not create a value-history point.

## Increment 8 endpoints

- `GET /api/notifications` — list the signed-in member's notifications for the selected organisation.
- `PATCH /api/notifications/:notificationId/read` — mark one notification as read.
- `POST /api/notifications/read-all` — mark all of the member's notifications in the organisation as read.
- `POST /api/notifications` — create an organisation-scoped notification for an existing member (writer roles only).
- `POST /api/products/:productId/feedback/bulk-update` — update status for 1–100 feedback records belonging to the product.
- `POST /api/products/:productId/requirements/bulk-update` — update status for 1–100 requirements belonging to the product.
- `POST /api/products/:productId/archive` and `POST /api/products/:productId/restore` — archive or restore a product without deleting its records.
- `GET /api/products/:productId/digest-snapshots` and `POST /api/products/:productId/digest-snapshots` — list and save historical digest checkpoints.

All routes use the organisation membership guard. Bulk operations validate every supplied record against the active organisation and product before applying changes.

## Increment 9 additions
- `GET /api/products/archived` — list archived products in the selected organisation, including archive timestamps.
- `POST /api/products/:productId/action-items/bulk-update` — update status for 1–100 unique action-item IDs. Every item must belong to the selected organisation and product; the operation is audited.

The workspace now includes an Archived products view with restore actions and bulk status controls on the Action items board.

## Increment 10 notification events
- `POST /api/releases/:releaseId/decisions` now creates `RELEASE_DECISION` notifications for other members of the organisation.
- `PATCH /api/releases/:releaseId` creates `RELEASED` notifications for other organisation members when the release first transitions to `RELEASED`.
- Notification writes are committed in the same database transaction as the release update/decision and remain organisation-scoped.


## Project reference and document history
- The Overview links to approved decisions and current project documents. The decision highlights endpoint returns at most three approved decisions within the selected organisation and project.
- `GET /products/:productId/documents` returns one row per document with a stable `id`, current `version`, and current immutable download `versionId`. Existing documents are version 1.
- `POST /products/:productId/documents/:documentId/versions` adds a signed revision for a BA or executive in that organisation. Archived projects are read-only. `GET .../:documentId/versions` lists immutable copy metadata for authorised readers, and `GET .../:versionId/download` downloads the exact copy.

## Managed delivery
- Assigned staff can use `POST /action-items/:taskId/escalate-blocker` with a `note` (3–2000 characters). This marks shared work blocked, records the note in the task discussion, and notifies its project manager. A task awaiting review must be returned before it can be escalated.
- Managed tasks must be unblocked before submitting work; a return decision adds feedback to the task discussion. Workbook changes and links to initiatives respect the same manager and pending-review restrictions.
- A shared task may set one optional `dependsOnTaskId` linking another shared task in the same project. Links cannot form loops. Remove links before making either task private. This is a planning link, not an automatic status change.
- A managed release requires the assigned project manager's latest Go or Conditional Go decision as well as the existing readiness checks. No Go prevents publishing or planning a deployment. Unmanaged releases retain their existing workflow.
- The executive project summary includes the assigned manager, visible blocked task count and shipped release count. Shipped releases do not imply that the project is closed.

## Initiatives and workflow (Increment 11)
- `GET /products/:productId/initiatives` — list initiatives with milestones and linked requirement/action counts.
- `POST /products/:productId/initiatives` — create an initiative.
- `PATCH /initiatives/:initiativeId` — update initiative details, status and dates.
- `DELETE /initiatives/:initiativeId` — delete an initiative; linked requirements/actions are retained and unlinked by the database relation.
- `POST /initiatives/:initiativeId/milestones` — add a milestone.
- `PATCH /milestones/:milestoneId` — update milestone status, date, description or order.
- `POST /action-items/:actionItemId/promote` — link an existing action item to an initiative in the same product and organisation; no duplicate task is created.
- `GET /products/:productId/workflow-stages` — return configured stages or the default seven-stage pathway.
- `POST /products/:productId/workflow-stages` — replace the product workflow stage configuration (2–20 stages).
- Requirement create/update accepts `initiativeId`; action-item create/update accepts `initiativeId`. Both validate same-product and same-organisation membership.
- KPI definition updates record a history snapshot at the current actual value with a note identifying the changed definition fields.

- `POST /initiatives/:initiativeId/transition` — move an initiative to an active workflow stage. Gate stages evaluate configured rules before allowing the transition.
- `GET /initiatives/:initiativeId/transitions` — return the organisation-scoped stage transition history and actor details.
- Supported gate rules: `requireNoBlockedActions`, `requireNoOpenActions`, `requireAllRequirementsScoped`, `requireAllRequirementsShipped`, `requireAllMilestonesCompleted`. Rules are evaluated only when the destination stage is marked as a gate.


## Document Intelligence (Increment 12)
- `POST /document-intelligence/upload` — multipart upload with `file` and `productId` fields. Supports `.xlsx`, `.docx`, searchable `.pdf`, `.csv` and `.txt`; maximum file size 15 MB. Uploads are extracted and staged for review; no workspace records are created at this stage. Exact-file SHA-256 duplicates within an organisation return HTTP 409 with the prior import ID.
- `GET /document-intelligence/products/:productId/imports` — list the product's import batches and candidate review records.
- `GET /document-intelligence/imports/:importId/source` — download the original retained source document, scoped to the active organisation.
- `PATCH /document-intelligence/candidates/:candidateId` — update candidate title, description, classification, confidence, owner label, due date, review note and review status (`NEEDS_REVIEW`, `APPROVED`, `REJECTED`).
- `POST /document-intelligence/imports/:importId/commit` — create approved feedback, requirements and action items in the import's product. Imported candidate records retain their native entity ID/type. Decision, risk, dependency and question candidates remain approved in the import register until their dedicated entity modules are introduced.
- Classification types: `REQUIREMENT`, `ACTION_ITEM`, `FEEDBACK`, `DECISION`, `RISK`, `DEPENDENCY`, `QUESTION`. Confidence bands: `HIGH`, `MEDIUM`, `LOW`; confidence is heuristic and not a probability. Candidate source references identify workbook sheet/row, DOCX paragraph, CSV row or extracted PDF/text segment where possible. Explicit owner labels, due dates and priority terms are prefilled when the source wording matches supported patterns.
- All routes require organisation membership. Writes require a role permitted by `assertCanWrite`; product, import and candidate access is organisation-scoped. Original source bytes and extracted text are retained with each batch; upload, review and commit activity is audited.

## Increment 26 — Personal work and reporting

### Personal work queue
`GET /products/:productId/my-work`

Returns a read-only personal queue for the authenticated organisation member: open action items assigned to the current user, pending approvals assigned to the current user, and unread notifications for the current user in the selected organisation. The response includes overdue counts. Action items and approvals are product-scoped; notifications are organisation-scoped.

### Ready-made reports
`GET /products/:productId/reports/:reportType`

Supported `reportType` values: `DELIVERY`, `REQUIREMENTS`, `RAID`, and `UAT`. An optional `initiativeId` query parameter focuses records on an initiative where the underlying record type has a direct initiative relationship. Product-level records that cannot be attributed to an initiative are explicitly identified in the delivery report. Reports are read-only and generated from current records; they are not persisted as a second copy of the data.

## v0.47 — Conversations and important email updates

### Conversations

These routes require a bearer token and `X-Organisation-Id`. Conversations are visible to members of their workspace and belong to one active product. Missing, foreign or archived products/conversations return 404. OWNER, ADMIN, PRODUCT_MANAGER and CONTRIBUTOR can create topics and reply. VIEWER can read, follow/unfollow and mark their own reading progress. Only the starter with a write role, OWNER or ADMIN can resolve/reopen a topic.

| Method | Endpoint | Request and response |
|---|---|---|
| GET | `/api/products/:productId/conversations` | Optional `page` (1–100000, default 1), `status` (`open`, `resolved`, `all`; default `open`). Returns `{conversations, pagination:{page,pageSize:25,total}, unreadCount}`. |
| POST | `/api/products/:productId/conversations` | `{title,body,clientId,mentionedUserIds?,contextType?,contextId?}` → `{created,conversation,message}` (201, including a successful replay). |
| GET | `/api/conversations/:id` | Returns `{conversation,messages,pagination:{pageSize:50,olderCursor,newerCursor,hasMore}}`, initially the latest 50 messages. |
| GET | `/api/conversations/:id/messages` | Same response as detail. Optional `before=messageId` **or** `after=messageId`; exclusive cursor, never both. |
| POST | `/api/conversations/:id/messages` | `{body,clientId,mentionedUserIds?}` → `{created,conversation,message}` (201). |
| PATCH | `/api/conversations/:id/read` | `{throughMessageId?}` → `{lastReadAt}`. Omitting the ID marks through the latest message. |
| PATCH | `/api/conversations/:id/follow` | `{following:boolean}` → `{following}` for the caller. |
| PATCH | `/api/conversations/:id` | `{resolved:boolean}` → `{conversation}`. |

Bodies and query objects reject unknown fields. Titles are trimmed, 1–180 characters; message bodies are trimmed, 1–5000 characters. `clientId` must be a UUID. `mentionedUserIds` defaults to `[]`, accepts at most 20 IDs and is deduplicated; every mentioned user must be a current organisation member. Record/cursor/user IDs are nonempty strings up to 100 characters; context type is up to 80 characters. Dates in responses are ISO timestamps or `null`.

`conversation` is a summary with:

```text
id, productId, title, createdBy:{id,name}, createdAt, updatedAt, resolvedAt,
following, lastReadAt, unread, messageCount,
lastMessage:{id,body,createdAt,author:{id,name}} | null,
context:{entityType,entityId,productId,title} | null, contextUnavailable, canManage
```

`lastMessage.body` is limited to 280 characters. A full `message` is `{id,body,createdAt,author:{id,name},mentionedUsers:[{id,name}]}`. These payloads do not expose email addresses. Linked context titles are safe record-type labels. Supply both context fields or neither: only a currently shareable record in the same organisation/product is accepted. Personal records, private action points, evidence attached to private action points and other conversations are rejected. A linked record that later becomes unavailable yields `context:null, contextUnavailable:true`; its stored identifiers and private title are not disclosed. A test-execution context resolves to its canonical parent test case.

Topics sort by `updatedAt DESC, id DESC`. `unreadCount` counts unread **conversations** in the requested status filter, across all pages; `unread` ignores the reader's own messages. Message pages always return oldest to newest using `(createdAt,id)` ordering. Without a cursor, or with `before`, `hasMore` means older messages remain and `olderCursor` is the first returned ID when more history exists. With `after`, `hasMore` means newer messages remain and `olderCursor` is null. `newerCursor` is the last returned ID; an empty `after` poll retains its supplied cursor. Invalid or cross-conversation cursors return 400. Clients retain their existing history cursor when polling forward and can refresh resolution/follow state from the included summary.

Keep the same `clientId` when retrying a send. Topic identity is product + author + clientId; reply identity is conversation + author + clientId. An identical normalized payload returns the saved records with `created:false`; changed content using the same key returns 409. Concurrent retries do not duplicate messages, audits or notifications. New replies to a resolved topic return 409, while replaying an already saved reply remains valid. Creating a topic follows it; replying follows it unless the author explicitly opted out. Merely reading does not count as opting out. Posting a reply does not mark earlier unseen replies read.

Read progress uses both message time and ID and never moves backwards. Marking through a message also marks only the caller's source-linked conversation notifications through that same boundary as read. Topic/reply/resolution writes and their audit/notification changes are transactional. `CONVERSATION_MENTION` and `CONVERSATION_REPLY` notify current members who are mentioned or following, excluding the sender; a mention still notifies someone who unfollowed. Repeating an unchanged resolution does not create another audit event. There are no message edit/delete or direct-message endpoints in this increment.

### Email preferences and verification

These routes require the same organisation membership, including VIEWER. Preferences are personal and organisation-scoped; verification confirms the authenticated account's existing email address. No route accepts a destination email address.

| Method | Endpoint | Request and response |
|---|---|---|
| GET | `/api/notification-settings` | Returns the settings object below. |
| PATCH | `/api/notification-settings` | Strict `{emailEnabled:boolean}` → updated settings. Enabling requires a verified address (otherwise 400) and configured delivery (otherwise 503). Disabling remains available. |
| POST | `/api/notification-settings/verify-request` | Empty body or strict `{}` → `{sent:true,expiresInSeconds:900,retryAfterSeconds:60}`. Sends a code only to the account's existing address. |
| POST | `/api/notification-settings/verify` | Strict `{code:"123456"}` (six digits) → settings. Incorrect, expired or exhausted codes return 400. |

```text
{emailEnabled, emailVerified, emailAddress, emailAvailable,
 verificationPending, retryAfterSeconds,
 delivery:{pending,failed,lastSentAt}}
```

Verification codes expire after 15 minutes, allow five failed attempts and are stored as keyed hashes. Requests are limited to one per minute and three per hour (429); an already verified address returns 400 on a new request. Provider/configuration failure returns 503. Verification does not enable email automatically. Email defaults off. Unchanged preference writes preserve the opt-in cutoff; disabling skips pending delivery rows. Verification and preference changes are audited.

Only new, unread source events after the current opt-in qualify: `ACTION_ASSIGNED`, `APPROVAL_ASSIGNED`, `APPROVAL_APPROVED`, `APPROVAL_REJECTED`, `CONVERSATION_MENTION`, `CONVERSATION_REPLY`. Manual `POST /api/notifications` cannot forge these reserved event types. Delivery rechecks membership, record access, opt-in, verification and read state; conversation replies additionally require continued following. Email contains a generic alert and authenticated workspace/notification link, without private work text. `SENT`/`lastSentAt` means provider acceptance, not confirmed inbox delivery.

### Protected delivery job

`GET` or `POST /api/internal/notifications/deliver` requires `Authorization: Bearer <CRON_SECRET>`; an ordinary user bearer token does not authorize it. An absent/short secret returns 503; a mismatched secret returns 401. This route does not use an organisation selector. It discovers up to 100 eligible notifications and processes at most 10 queued deliveries per invocation, with a 25-second processing budget. Response: `{ready,queued,accepted,skipped,failed,retried}`. If email configuration is incomplete, an authorized call returns `ready:false` and zero counters.

Email availability requires a server-side Resend key (at least 16 characters), a valid `NOTIFICATION_FROM` email address, an HTTPS origin-only `APP_PUBLIC_URL`, `CRON_SECRET` of at least 32 characters, and `NOTIFICATION_DELIVERY_INTERVAL_MINUTES` set to an integer from 1 to 15. Local HTTP origins are allowed only outside production. Configure and verify a recurring authenticated scheduler before setting that interval: the variable is a readiness gate, **not** a scheduler installer. Request-triggered background delivery also runs after relevant authenticated workspace activity, but does not replace the recurring job. Incomplete email configuration leaves in-app communication available and email opt-in unavailable.

The durable queue uses leased jobs, frozen payloads and stable provider idempotency keys. Retryable errors receive exponential backoff, at most five attempts and a 23-hour delivery age limit; statuses are `PENDING`, `PROCESSING`, `SENT`, `FAILED` and `SKIPPED`. Provider credentials and raw provider error bodies are not returned through these APIs.
