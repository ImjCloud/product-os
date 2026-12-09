# Product OS 2.0 — v0.44.0 requirements and release workflow

Development checkpoint: 9 December 2026. This increment simplifies requirements and action-point entry and connects completed delivery work to a release draft. It retains the approved v0.43 design and the existing dashboard, feedback, backlog, release readiness, metrics, digest and Microsoft integration code.

## Everyday workflow

Open **Requirements** or **Tasks**, then **Import / export workbook**. Download the template, fill the sheets needed, upload, review the preview and confirm. The blank workbook contains Instructions and three data sheets, with no example records to import accidentally.

| Sheet | Visible columns |
| --- | --- |
| Requirements | Reference, Title, Acceptance criteria, Owner, Priority, Status, Due date |
| Action Points | Reference, Requirement reference, Title, Description, Owner email, Priority, Status, Due date, Visibility |
| Comments & Feedback | Reference, Record type, Record reference, Type, Comment |

Reference and Title are required for requirements and tasks. Use short references such as REQ-001 and TASK-001; they connect related rows without depending on order. Comments and feedback are optional and remain on a separate sheet. A requirement's Owner is an accountable-owner label; task Owner email must match a current organisation member.

New templates physically omit Problem, User story, Initiative ID, RICE inputs, technical IDs/timestamps, extra task dates and original comment attribution columns. Exports show the same simple columns, while retaining existing context, scoring, scheduling, attribution and update metadata in hidden columns at the end. The full filter range includes those columns so sorting keeps row identity and versions together. Hidden cells undergo the same validation as visible cells. Previously downloaded full-column workbooks remain supported.

Use **Export current records** before updating existing work. Keep complete rows together when copying or sorting. The workbook carries update identity and version information automatically; stale or conflicting updates are rejected. Existing advanced data is preserved, and omitted records are never deleted.

The requirement create/edit form shows the essentials first. Additional context, initiative linkage and RICE inputs remain available in a collapsed optional section. The requirement table shows delivery information by default; **Show prioritisation** reveals the existing RICE view. Missing optional problem statements, user stories or initiative links no longer lower requirement quality scores. Acceptance criteria and other development-quality checks remain active.

## Completion creates a draft

The user confirmed that completion of the action points under a requirement should prepare a release. The team workflow uses **shared** action points consistently with existing task visibility and workflow gates.

- Completing the last shared action point creates one release in `PLANNING`, linked to its requirement. A newly created completed shared task, or deliberately sharing/linking completed work, is evaluated too.
- A requirement must have at least one shared action point and all its shared action points must be `DONE`.
- Private tasks are personal work. They neither trigger nor block a shared release. Standalone tasks, an empty requirement, ordinary edits to an already completed task and deleting unfinished work do not trigger a release.
- An existing release link is retained. Otherwise an editable label such as **Draft 1** is allocated; the application does not infer a major, minor or patch version.
- Reopening and completing work again cannot create another draft for the same requirement. Renaming or unlinking the original draft also preserves its identity; a subsequent completion can relink it.
- All eight standard readiness checks start unchecked. Completion does not mark the requirement `SHIPPED`, the release `READY` or the release `RELEASED`.
- Existing completed work is not backfilled automatically by deployment.

Single-task edits, bulk completion and workbook commits use the same server logic. Workbook completion is evaluated after every row has been applied, so a later unfinished row prevents an intermediate draft. Save/import confirmations and requirement details provide **Review release draft** navigation. Overview navigation remains intact.

## Access, transactions and audit

Organisation and product scope come from the authenticated API context, never spreadsheet columns. Existing membership, write-role, private-task and same-product link checks remain. Viewer roles can download/export and read, but cannot import or complete work.

Task, requirement and release mutations coordinate a product-level database guard. The guard performs a scoped PostgreSQL `UPDATE` that sets `updatedAt` to itself: it creates a fresh database row version without changing any visible business field or timestamp. This both serializes normal writers and forces an outdated serializable workbook transaction to fail safely. A conflicting workbook returns HTTP409 and requires a fresh preview; its attempted changes roll back.

The guard is necessary because a plain row lock alone did not invalidate a waiting workbook's earlier serializable snapshot. A controlled test reproduced two completed tasks with no draft before the correction and verified conflict/retry with exactly one draft afterward.

Task changes, draft creation, eight checklist rows, requirement linkage, import receipt and their audit entries commit or roll back together. The unique nullable `Release.sourceRequirementId` records automatic draft identity independently of its editable label. Release audits contain no private-task details. Private activity does not change the public product timestamp.

The existing no-write preview, fingerprint idempotence, stale-version checks and append-only comment history remain. Workbook limits are still 5 MiB and 1,000 populated data rows; decompression and XML bounds, formula/macro/external-link rejection and literal-string exports remain enforced.

## API and persistence changes

- Task create/update/bulk and workbook commit responses add `releaseDrafts: [{ id, version }]` for newly created drafts; existing response fields are retained. Replays return an empty draft list.
- Requirement list/detail responses include the linked release's `id`, `version` and `status`.
- Manual and automatic release creation share the same checklist factory. Manual release creation, version changes and readiness updates coordinate with completion mutations.
- Additive migration: `20261209210000_requirement_completion_release` adds nullable unique `Release.sourceRequirementId` and its foreign key. Existing releases keep null source IDs. No table or existing user data is removed.

## Files changed

| Area | Files |
| --- | --- |
| Workbook columns, compatibility and safe export | `src/workbook/workbook-file.ts`, its spec, `workbook-plan.spec.ts` |
| Completion orchestration and guards | `src/releases/release-completion.ts`, its spec; action-items, releases, requirements and workbook controllers |
| Optional requirement-quality guidance | `src/requirements/requirement-quality.ts`, its spec and requirements controller tests |
| Simpler forms, table and release navigation | `apps/web/components/RequirementFields.tsx`, `RequirementDetail.tsx`, `WorkbookPanel.tsx`, `Workspace.tsx`, `apps/web/lib/types.ts` |
| Persistence | `prisma/schema.prisma` and the new additive migration |
| End-to-end regression coverage | `test/completion-release.integration.mjs`, `test/workbook.integration.mjs`, `test/workbook-browser.mjs` |
| Version and repeatable checks | Root/web package manifests and lockfile root metadata; `test:integration` now includes completion-release coverage |

## Validation

Final local verification completed on 9 December 2026:

- API typecheck and production build passed; Next.js production build passed.
- 25 Jest suites / 121 tests passed.
- All 21 migrations applied to fresh PostgreSQL 16.16.
- Final integration run: workbook 54 checks, privacy 31 checks, completion-release 39 checks; all 124 passed after the concurrency correction.
- Final Chromium run: 41 workflow checks passed, including completion-to-release navigation, viewer restrictions and mobile keyboard/navigation behaviour.
- Source syntax/JSON/migration-integrity and whitespace checks passed. Existing warnings about duplicate historical migration timestamp prefixes and the frontend's two lockfiles remain; all migrations and builds completed.

Earlier browser attempts stopped on Chromium entrypoint resolution and navigation/focus timeouts. The final harness uses the explicit Chromium module entrypoint, waits for the document and selected workspace before testing navigation, and passed the complete 41-check run. No assertion was removed.

Commands for a disposable local database:

```bash
npm run check
npm run web:build
npm run db:deploy
npm run test:integration
npm run verify:source
```

For the browser workflow, install Playwright separately, build the frontend with `NEXT_PUBLIC_API_URL=http://localhost:3000/api`, and run `npm run test:browser` against the migrated disposable database. Set `PLAYWRIGHT_MODULE_PATH` and `CHROMIUM_EXECUTABLE` or an explicit Chromium module entrypoint when needed. The test starts local API/web servers and removes its synthetic records afterward.

The integration suite tests ordinary completion, bulk completion, real concurrent HTTP calls, a controlled mixed task/workbook lock race, repeat/reopen/rename/unlink cases, private work, cross-product/organisation restrictions, viewer roles, final workbook batch state, safe exports, legacy imports and forced database failures. Readiness gates remain covered. Browser checks exercise template download/import, optional fields, prioritisation, linked tasks, completion-to-release navigation, viewers and mobile navigation.

## Rollout and next step

Production rollout uses the existing GitHub/Vercel pipeline: deploy the additive migration with the API, verify its readiness, then promote the matching API and frontend revisions. The existing production build command runs `npm run db:deploy` before the API build. Deployment evidence and the exact live revision belong in the pull request, rather than a guessed success claim in source.

User acceptance check: download a fresh template, add one requirement and two **SHARED** action points, import them, and complete the tasks one at a time. The first completion should create no release; the last should offer one draft with eight unfinished readiness checks. Reopen and complete a task to confirm that the same release is retained.

This increment does not claim completion of the broader authentication/session, Microsoft Graph, dependency-upgrade or production operations roadmap. Live Microsoft sign-in, backup/restore and load testing were not exercised here. The earlier v0.41 workbook checkpoint and its dependency findings remain available in Git history; they are historical evidence, not a fresh dependency audit.
