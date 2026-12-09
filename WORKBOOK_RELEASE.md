# Product OS 2.0 — v0.45.0 templates and connected release work

Development checkpoint: 9 December 2026. This increment restores the requested workbook fields and connects requirements, shared action points and releases through the existing workspace. It retains the approved visual design and the current dashboard, feedback, backlog, performance, digest and Microsoft integration code.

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

The existing readiness endpoint adds delivery totals and includes unfinished shared work in `canMarkReady`. Existing response fields remain. No database migration or dependency upgrade is introduced in v0.45.0; the prior 21 migrations and v0.44 automatic-draft identity remain unchanged.

Mutations retain the product-level PostgreSQL MVCC guard, serializable workbook conflict handling, role checks, scoped links and transactional audit entries. Workbook conflicts return HTTP409 and require a fresh preview. The scope guard makes one batched closed-release lookup for a workbook, rather than querying once per row.

Existing import/export protections remain: no-write preview, fingerprint idempotency, stale-version checks, append-only comments, 5 MiB/1000-row limits, decompression/XML bounds, formula/macro/external-link rejection and literal-string exports.

## Files changed

| Area | Files |
| --- | --- |
| Restored workbook fields and compatibility | `src/workbook/workbook-file.ts`, its spec, `workbook-plan.spec.ts`, `test/workbook.integration.mjs` |
| Linked-work queries, readiness and scope | New `src/releases/release-work.ts` and spec; releases, requirements, action-items and workbook controllers; requirement-controller tests |
| Existing automatic-draft protection | `src/releases/release-completion.ts` and its spec |
| Requirement picker and release drilldown | New `apps/web/components/ReleaseWorkPanel.tsx`; `RequirementDetail.tsx`, `RequirementFields.tsx`, `WorkbookPanel.tsx`, `Workspace.tsx`, `apps/web/app/styles.css` |
| Repeatable regression checks | New `test/release-work.integration.mjs`; expanded `test/workbook-browser.mjs`; root integration script |
| Release metadata and notes | Root/web package manifests and lockfile version metadata, this document |

## Validation

Final local verification completed against the v0.45.0 source:

- API typecheck and production build passed; Next.js production build passed.
- All 26 Jest suites / 154 unit tests passed.
- All 21 migrations applied on disposable PostgreSQL 16.16.
- Workbook 54, action privacy 31, automatic completion/release 39 and connected release work 76 integration checks passed: 200 HTTP/database checks in total.
- The final Chromium run passed 53 workflow checks, including restored columns, import, release assignment, both drilldown directions, reopened-work warnings, viewer restrictions and mobile layout/navigation. No browser runtime errors were recorded.
- Source syntax, JSON, migration-file integrity and whitespace checks passed.

The first browser attempt identified an ambiguous release-picker accessible label; the select now explicitly declares `aria-label="Release plan"`. A later attempt timed out while sending a viewer pointer click even though its captured page had reached Releases. The unchanged test then passed in full on rerun after the other test processes finished; no assertion or timeout was weakened. Existing notices about two frontend/root lockfiles and duplicate historical migration timestamp prefixes remain; builds and all migrations completed.

The new suite covers direct/parent links and deduplication; privacy; organisation/product/viewer boundaries; dates and assignees; pagination; Planning-only assignments; reopened work; missing historical checklists; manual releases; automatic draft identity; audit rollback; direct, parent, visibility and deletion scope changes; private/equivalent-membership allowances; workbook row errors and atomic rejection; closure after preview; and two controlled concurrency cases.

A real pre-fix regression was reproduced locally: a reopened task was detached from a Ready release and the release could then be published. The fixed suite verifies rejection of that detachment and of equivalent API/workbook bypasses. A controlled reopen-before-Ready race and a Ready-before-unlink race both pass.

Commands against a migrated disposable database:

```bash
npm run check
npm run web:build
npm run db:deploy
npm run test:integration
npm run verify:source
```

For browser checks, build the frontend with `NEXT_PUBLIC_API_URL=http://localhost:3000/api`, then run `npm run test:browser` against the disposable database. Supply Playwright and Chromium through the documented environment variables when they are installed outside the project. Use an explicit Chromium module entrypoint rather than a package directory. The harness starts local API/web servers and removes its synthetic records afterward.

## Rollout and next step

Use the existing GitHub/Vercel pipeline. Verify both previews, deploy the matching API and frontend, then verify the exact live revision and public readiness. The API production build continues to run `npm run db:deploy` before compilation. Exact deployment evidence belongs in the pull request rather than a guessed success claim in source.

Acceptance check: download a fresh template and confirm Problem and Start date; import a requirement with shared tasks; open its details and assign a Planning release; inspect View linked work; navigate to a task, change it and verify the refreshed delivery totals. Completing all tasks should preserve the existing draft behavior. An unfinished task must block Ready/Released and deployment planning.

The next linking increment is feedback-to-requirement traceability: create or select a requirement from feedback, retain the source link, and show that relationship in the existing detail views. Keep it inside the current workflow rather than introducing another main screen.

This increment does not claim completion of the broader authentication/session, Microsoft Graph, dependency-upgrade or production-operations roadmap. Live Microsoft sign-in, backup/restore and load testing were not exercised here.
