# Product OS 2.0 — v0.46.0 connected requests and My Work

This increment connects source requests, requirements, delivery and the personal work queues through the existing workspace. It restores accurate My Work totals, makes individual activity records navigable and prevents obsolete requests from replacing the current product's data. The v0.45 template and release behavior below remains part of the current workflow.

## Download, fill and import

Open **Requirements** or **Tasks**, then **Import / export workbook**. Download the template, fill the sheets needed, upload, review the preview and confirm. The blank workbook contains Instructions and three data sheets, without example records to import accidentally.

| Sheet | Visible columns |
| --- | --- |
| Requirements | Reference, Title, **Problem**, Acceptance criteria, Owner, Priority, Status, Due date |
| Action Points | Reference, Requirement reference, Title, Description, Owner email, Priority, Status, **Start date**, Due date, Visibility |
| Comments & Feedback | Reference, Record type, Record reference, Type, Comment |

Requirements now have eight visible columns; action points have ten; comments and feedback retain five. Problem appears after Title. Start date appears immediately before Due date. Both restored fields are optional, and a supplied start date cannot be after the due date. Problem is also visible in the ordinary requirement form and detail view. Task and release-linked-work views show start and due dates.

Reference and Title remain required for requirements and tasks. Short references such as REQ-001 and TASK-001 connect related rows without depending on their order. Comments and feedback remain optional on their own sheet. A requirement Owner is an accountable-owner label; task Owner email must match a current organisation member.

User story, Initiative ID, RICE inputs and technical metadata stay outside the blank template. Exports retain existing context, scoring, scheduling, attribution and update metadata in hidden columns after the visible columns. Filters include those hidden columns so sorting preserves complete rows. Hidden cells receive the same validation as visible cells. Both the earlier seven/nine-column compact workbook and the older full-column workbook remain importable.

Use **Export current records** before updating existing work. Keep complete rows together when copying or sorting. The workbook carries record identity and version information automatically; conflicting or stale updates are rejected. Omitted records are never deleted, and omitted optional columns preserve existing values.

## Connect a request to its delivery

Open a row in **Requests & feedback** to inspect its source and current connection. Choose an existing **Linked requirement**, or use **Create requirement from request**. New requirement creation asks for a title and acceptance criteria; the source text becomes its problem statement, and source owner, severity-derived priority and due date become sensible defaults. The user can refine these through the existing requirement editor.

Creation and source linkage are one transaction with audit history. A repeated or simultaneous conversion reuses the existing linked requirement rather than creating another one. Link changes do not silently move tasks, close feedback, ship requirements or change release scope.

Requirement details show **Source requests**, with navigation back to each request. Connected feedback shows its requirement and planned release, so the path is request → requirement → action points → release, with links back to the source. The reverse source list is bounded to the latest 50 and shows the full count. Unsafe historical source URL schemes are not clickable; new source URLs must use HTTP or HTTPS.

## My Work and activity connections

My Work has four independent queues: assigned actions, pending approvals, personal follow-ups and unread updates. Each queue displays up to 25 rows per page, while its summary counts all accessible matches in the database. Dates due today are not incorrectly labelled overdue at midnight; task and approval due dates use UTC calendar-day semantics, while scheduled follow-up timestamps retain exact-time semantics.

Click an action to open and focus its task card. Completing it removes it from the open queue when you return. Click an approval to review the exact request and enter its decision note inline. Assigned approvers retain the API's existing decision permissions, including a Viewer explicitly assigned to decide; creating approval requests still requires a write role. The focused approval endpoint keeps older requests reachable beyond the ordinary list's 300-record cap.

Personal follow-ups and timeline entries open the exact personal action and clear filters that would otherwise hide it. Personal OWNER/EDIT/VIEW grants control the available actions alongside organisation role checks. Individual action sharing does not reveal its private parent tracker's title. Editing a draft captured from meeting notes keeps keyboard focus as you type.

The personal timeline now includes recent updates on older tasks. It combines the newest creation and update records, then returns the latest 100 accessible events; reports explicitly state that limit. It records the correct creator and refreshes action activity time after a note-only update.

Unread updates remain organisation-wide and are labelled accordingly. A notification resolves its destination through a server-authorised target endpoint, opens the target's actual product and record, and persists its read status. The notification inbox remains connected after a message is read. Missing, archived, deleted or inaccessible destinations produce an unavailable response; notification text is never executed as a URL. A product created during the current session can be discovered before navigation without requiring a page reload.

## Loading and query improvements

- My Work rows and exact counts share one repeatable-read database snapshot.
- Notification pagination, counts and read actions use the same parameterized SQL visibility predicates. Correlated EXISTS replaces loading every organisation task ID into an application-side list.
- Activity mutations use the parent revision refresh once, instead of requesting a manual reload and an immediate duplicate revision reload.
- Obsolete product/panel requests are cancelled or ignored. During a product switch the previous product's content is hidden until matching data arrives. Delayed discussion responses cannot overwrite another task's comments.
- Cross-product notification and portfolio navigation retain the requested record and register type through loading. Initiative targets select the requested initiative.
- Mobile navigation focuses the drawer as it opens, traps keyboard focus while open, restores focus on close and restores scrolling after sign-out.
- Feedback and notification views have been extracted from the large workspace component into focused components; a shared destination map keeps activity routing consistent.

These are specific query/request and correctness improvements. No load-test, throughput or latency benchmark is claimed.

## Connect a requirement to a release

In a requirement's detail view, choose a **Release plan** and click **Save release link**. Only releases in Planning are offered as new destinations. A linked release provides a navigation button back to its release card.

Open **View linked work** on any release to see:

- Linked requirements, their owners, due dates and shared-task completion counts.
- Shared action points, their owners, start/due dates and status.
- Delivery totals, completed work and outstanding or blocked work.
- Buttons that open the existing requirement detail or focus the existing task card.

The view includes tasks linked directly to the release and tasks whose parent requirement belongs to the release. A task that qualifies both ways is counted once. Private tasks are excluded, including private tasks owned by the signed-in user. Each list is independently paginated in groups of 25; totals cover all matching records. No new main navigation section is introduced.

The browser discards stale requests after an organisation/account, release, page or workspace revision change. Reopening the panel refreshes its records. Viewer roles can inspect linked work but cannot change release plans, checklist items or release status.

## Completion and readiness

The existing completion workflow remains: completing all shared action points under a requirement prepares one release draft in Planning. There must be at least one shared action point. Private tasks neither trigger nor block that draft. An existing release link is retained; no major/minor/patch version is guessed. All eight initial readiness checks remain unchecked. Completion does not automatically mark a requirement Shipped or a release Ready/Released.

Repeated completion, reopening and renaming preserve the original draft identity. A previously unlinked automatic draft can be relinked while it remains in Planning; an already Ready or Released historical source is not silently relinked. Deletion of unfinished work is not a completion event. Workbook completion is evaluated after the whole batch has been applied, so later unfinished rows prevent an intermediate draft.

Marking a release Ready, marking it Released, and planning a deployment now require both a nonempty completed release checklist and no unfinished linked shared action points. These conditions are checked against current database records inside the product mutation guard. Existing manual releases with no linked work remain usable through their checklist.

Tasks can still be reopened for corrections. If a task is reopened under a Ready release, publication and deployment planning are blocked until the outstanding work is resolved. Changing the membership of shared work in a Ready or Released release requires returning the affected release to Planning first. This includes adding/removing requirement links, adding/removing task links, changing visibility, deleting a linked task, or moving a task to another requirement. Ordinary title, owner, date and status edits remain allowed. Removing a redundant direct or parent link is allowed when the effective set of release memberships stays identical.

Workbook preview reports affected rows, and commit rechecks release scope under the transaction guard. A release that closes after preview cannot accept the earlier proposed scope change. The historical legacy JSON migration path is preserved: it imports private tasks and can associate imported historical requirements with existing releases. The new Planning-only picker rule applies to normal requirement editing; the shared-task scope guard applies to task editing and workbook import.

## API, access and transaction behavior

New endpoint:

```text
GET /api/releases/:releaseId/work?requirementPage=1&actionPage=1
```

The response contains release identity/status, delivery totals, paginated requirements, paginated shared action points and independent pagination metadata. Query parameters must be canonical positive integers, at most 100000; unknown parameters are rejected. Read queries use one repeatable-read transaction and enforce organisation/product scope on records and parent relations.

The existing readiness endpoint adds delivery totals and includes unfinished shared work in `canMarkReady`. Existing response fields remain. No database migration or dependency upgrade is introduced in v0.46.0; the prior 21 migrations and v0.44 automatic-draft identity remain unchanged.

Mutations retain the product-level PostgreSQL MVCC guard, serializable workbook conflict handling, role checks, scoped links and transactional audit entries. Workbook conflicts return HTTP409 and require a fresh preview. The scope guard makes one batched closed-release lookup for a workbook, rather than querying once per row.

Existing import/export protections remain: no-write preview, fingerprint idempotency, stale-version checks, append-only comments, 5 MiB/1000-row limits, decompression/XML bounds, formula/macro/external-link rejection and literal-string exports.

## Files changed in v0.46.0

| Area | Files |
| --- | --- |
| Source request API and reverse links | `src/products-feedback/products-feedback.controller.ts`, schemas and specs; `src/requirements/requirements.controller.ts` |
| Accurate work queues and notification routing | `src/workspace-intelligence/workspace-intelligence.controller.ts`; notification access/controller/spec files |
| Personal activity privacy and targeted approvals | `src/personal-tracking/personal-tracking.controller.ts`, new `personal-tracking-access.ts`; `src/approvals/approvals.controller.ts` |
| Source request and inbox UI | New `apps/web/components/FeedbackPanel.tsx`, `NotificationsPanel.tsx`; `RequirementDetail.tsx`; `apps/web/lib/types.ts` |
| Connected personal activity and navigation | `MyWorkPanel.tsx`, `ApprovalsPanel.tsx`, `PersonalTrackingPanel.tsx`, `InitiativeCommandPanel.tsx`, `Workspace.tsx`, new `apps/web/lib/work-links.ts`, `apps/web/app/styles.css` |
| Regression coverage | New `test/feedback-linking.integration.mjs`, `test/my-work.integration.mjs`; expanded `test/workbook-browser.mjs` |
| Repeatable checks and release metadata | Root/web manifests and lockfile version metadata, this document |

## Added API boundaries

- `POST /api/feedback/:id/requirement`: atomic source conversion; returns `{created, requirement}`.
- `GET /api/feedback/:id/detail`: scoped source and requirement/release metadata.
- `PATCH /api/feedback/:id`: adds same-product `requirementId` link/unlink; existing fields retained.
- `GET /api/requirements/:id/detail`: adds bounded `sourceFeedback` and exact `sourceFeedbackTotal`.
- `GET /api/products/:id/my-work`: adds `actionPage`, `approvalPage`, `followUpPage`, `notificationPage`, exact summary counts and pagination. Unknown/invalid query parameters are rejected.
- `GET /api/notifications/inbox?page=1`: paged accessible inbox and unread count. Existing `/notifications` array remains compatible.
- `GET /api/notifications/:id/target`: current recipient access, actual product and safe internal record identity.
- `GET /api/products/:productId/approvals/:id`: focused request read with the existing organisation/product boundary.

## Validation

Current local validation:

- API typecheck and production build passed.
- All 26 Jest suites / 183 tests passed.
- All 21 migrations applied on disposable PostgreSQL 16.16.
- All 322 HTTP/database integration checks passed: workbook 54, action privacy 31, automatic completion/release 39, connected release work 76, feedback linking 57 and My Work 65.
- The final web production build passed.
- All 82 Chromium workflow checks passed: the existing 53 checks plus 29 connected-work assertions, including desktop/mobile navigation, source conversion, My Work activities, cross-product targets, private-record restrictions, assigned Viewer approval and deliberately delayed responses. No browser runtime errors were reported.
- Source verification passed for 130 TypeScript/TSX files, eight JSON files and all 21 migration files.
- The browser harness preserves its 15-second action timeouts, closes completed role contexts and retains the base launch flags when an external Chromium package is used. The final run used normal browser web security. Screenshot capture is opt-in; no screenshot was produced by that successful run.

The new backend checks cover concurrent and repeated source conversion, manual-link races, audit rollback, historical malformed links, scoped source metadata, counts above former list limits, independent pages, due-today behavior, notification target/read privacy, revoked sharing, focused approvals beyond the list cap, and new timeline updates on old actions.

Commands against a migrated disposable database:

```bash
npm run check
npm run web:build
npm run db:deploy
npm run test:integration
npm run verify:source
```

For browser checks, build the frontend with `NEXT_PUBLIC_API_URL=http://localhost:3000/api`, then run `npm run test:browser` against the disposable database. Supply Playwright and Chromium through the documented environment variables when they are installed outside the project. Use an explicit Chromium module entrypoint rather than a package directory. The harness starts local API/web servers and removes its synthetic records afterward. Set `BROWSER_SCREENSHOT_PATH` only when a screenshot artifact is required.

## Rollout and next step

Use the existing GitHub/Vercel pipeline. Verify both previews, deploy the matching API and frontend, then verify the exact live revision and public readiness. The API production build continues to run `npm run db:deploy` before compilation. Exact deployment evidence belongs in the pull request rather than a guessed success claim in source.

Acceptance check: create a request, convert or link it to a requirement, and follow its tasks/release. In My Work, open an assigned task, update it and return to the queue; open a personal follow-up and add a progress note; open an unread update for a different product and confirm the correct record is focused. An assigned approval should be reviewable from the same queue. Viewer/private-record restrictions must remain consistent.

The next increment should consolidate cross-record traceability for the remaining specialist analysis records and introduce targeted data loading where measured usage warrants it. Avoid adding another main screen or claiming every operational integration has been tested here.

This increment does not claim completion of the broader authentication/session, Microsoft Graph, dependency-upgrade or production-operations roadmap. Live Microsoft sign-in, backup/restore and load testing were not exercised here.
