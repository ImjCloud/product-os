# Product OS 2.0 — v0.41.0 workbook workflow

Development checkpoint: 9 December 2026. Based on the existing `simplify/workspace-navigation` branch. This completes the combined workbook workflow and its linked requirement/task experience. It is not a declaration that every historical Product OS roadmap item or production operation is complete.

## User workflow

Open **Requirements** or **Tasks**, then **Import / export workbook**. Download the template, fill the relevant sheets, upload it, review the row-level preview, and confirm. The workbook contains Instructions, Requirements, Action Points, and Comments & Feedback; examples stay in Instructions and are never imported.

Requirements include problem, user story, acceptance criteria, accountable owner, priority, status, due date, initiative and RICE inputs. Action points include the requirement reference, title/description, owner email, priority, status, visibility, start/due/follow-up dates and initiative. Comments and feedback link to either record type and retain source attribution and date separately from the authenticated importer.

Requirements and tasks need a unique reference and title. References are exact and case-sensitive. Task owner emails resolve to current organisation members. Requirement owners remain the existing free-text label. Tasks default to PRIVATE (creator-only); assigning another member requires SHARED. Completing tasks does not automatically ship a requirement.

Click a requirement title to read its details, visible linked tasks, progress, and comment history. Add a comment or create an already-linked task there. Clicking a linked task opens and focuses its existing card. The four Overview counts navigate to their modules, and priority tasks navigate to their cards.

## Data and access decisions

- Reuses the existing Requirement and ActionItem models. No parallel task system or additional navigation destination.
- Additive migration adds requirement reference/priority/due date, task reference/start/follow-up dates, requirement comments, comment source metadata and an import receipt.
- Product and organisation are determined by the authenticated API context, never by spreadsheet columns. Membership, write role and active-product state are checked again at commit.
- Preview writes nothing. Commit reconstructs and checks the reviewed plan in a serializable PostgreSQL transaction. Requirements, tasks, comments, assignment notifications, audit and receipt succeed or roll back together.
- A database unique key on organisation/product/importer/file fingerprint makes retries idempotent. References also identify unchanged rows across different workbook files.
- Existing records can be changed only through an export retaining Record ID and Updated at. Stale versions are rejected. Missing optional columns preserve existing values; explicit blanks clear nullable/text values. Blank status/priority/RICE cells retain existing values or new-record defaults. Omitted records are never deleted.
- Comments are append-only. Re-importing identical comments is unchanged; corrections need a new comment reference. Comment references are unique within their parent record.
- Exports use a repeatable-read snapshot and preserve links. Hidden private tasks and their comments are excluded. An export over the row budget fails explicitly rather than truncating records.
- No uploaded workbook bytes are retained. Receipts contain a fingerprint and counts. Private text stays in access-controlled task records and task audit entries; the batch audit stores only the product ID.

## File safety and limits

Workbooks are limited to 5 MiB and 1,000 populated data rows. Actual ZIP inflation is capped at 10 MiB per entry and 20 MiB in total before ExcelJS loads the workbook. Archive paths, entries, XML allocation ranges and sheet/cell/header structure are checked. Formulas, links, macros, embedded files, invalid dates, unknown populated columns/sheets and unresolved references are rejected. Formula-like plain text is exported as literal string cells.

The existing document intelligence extractor also received actual decompression bounds (25 MB per entry / 50 MB aggregate), including aggregate PDF bounds. Existing personal-action, UAT and legacy-import arrays are rejected above their documented limits before Zod traverses them.

## API boundaries

All paths below begin with `/api`, require Bearer authentication and `X-Organisation-Id`, and use the existing organisation guard.

| Method and path | Result |
| --- | --- |
| GET `/products/:productId/workbook/template` | Download blank `.xlsx` template |
| GET `/products/:productId/workbook/export` | Export visible current records with IDs and versions |
| POST `/products/:productId/workbook/preview` | Multipart `file`; returns counts, row operations, issues and previewHash |
| POST `/products/:productId/workbook/commit` | Multipart `file` and `previewHash`; atomic import or idempotent receipt |
| GET `/requirements/:requirementId/detail` | Requirement, visible linked tasks and comments |
| POST `/requirements/:requirementId/comments` | Append `{ "body": "..." }` with author and audit |

Viewer roles can download/export and read details, but cannot preview or commit mutations or add comments. Unexpected multipart data returns a controlled client error. Existing create/edit endpoints accept the new dates/priority/visibility fields with validation.

## Privacy corrections

The shared action visibility helper now covers portfolio summaries, My Work, reports, change impact, traceability (including nested tasks), initiative counts/promotion, Overview aggregates and notifications. Historical initiative audit counts are redacted. Organisation workflow gates assess shared tasks consistently.

New saved digests are generated server-side using shared tasks. Trusted audit events determine shared snapshot scope; old browser-supplied JSON cannot grant access. Older unclassified snapshots are visible to their creator, labelled LEGACY, and compared only with snapshots of the same scope. Existing metric-direction calculation is reused.

## Changed file groups

| Area | Files |
| --- | --- |
| Workbook API and validation | `src/workbook/workbook.controller.ts`, `workbook-plan.ts`, `workbook-file.ts`; registration in `src/app.module.ts` |
| UI | `apps/web/components/WorkbookPanel.tsx`, `RequirementDetail.tsx`, `Workspace.tsx`, `apps/web/lib/types.ts`, `apps/web/app/styles.css` |
| Persistence | `prisma/schema.prisma`, `prisma/migrations/20261209170000_workbook_import/migration.sql` |
| Manual requirements/tasks | Controllers and schemas under `src/requirements/` and `src/action-items/` |
| Privacy | Controllers under organisations, workspace-intelligence, analysis-registers, analysis-delivery, initiatives, metrics, audit and notifications; `notification-access.ts` |
| Input safety | Document extractor, legacy mapper, personal/UAT collection bounds, `src/shared/upload-exception.filter.ts`, Multer declarations |
| Dependencies | Root and web `package.json` / lockfiles; versions advanced to 0.41.0 |
| Regression checks | Workbook codec/plan, extractor, collection/input/filter Jest tests; `test/workbook.integration.mjs`, `test/action-visibility.integration.mjs`, `test/workbook-browser.mjs` |

## Checks completed

- Backend TypeScript check and production build passed.
- Jest: 22 suites, 99 tests passed.
- Next.js production build passed, including its TypeScript checks.
- Full chain of 20 migrations applied to fresh PostgreSQL 16.16.
- Workbook HTTP/PostgreSQL checks include links, dates/owners, source attribution, no-write preview, role/tenant boundaries, safe updates, stale-version rejection, concurrent retries and a forced database rejection proving complete rollback.
- Privacy integration: 31 assertions passed on PostgreSQL.
- Chromium: 22 workflow assertions passed against the compiled API and production frontend; no page errors. Includes all four Overview cards, download, invalid preview, import, discussion, linked-task creation, duplicate no-op and viewer restrictions.
- Source-integrity checks and `git diff --check` passed. Historical duplicate migration timestamp prefixes remain unchanged; their full lexical deployment order succeeded.

To reproduce after installing dependencies and configuring a **disposable local** `DATABASE_URL`:

```bash
npm ci
npm --prefix apps/web ci
npm run prisma:generate
npm run check
npm --prefix apps/web run build
npm run db:deploy
npm run test:integration
npm run verify:source
```

For the browser check, install Playwright in the test environment (not a production dependency), provide its module via `PLAYWRIGHT_MODULE_PATH` if it is outside this project, and optionally set `CHROMIUM_EXECUTABLE` or `CHROMIUM_PACKAGE_PATH`. Build the web app with `NEXT_PUBLIC_API_URL=http://localhost:3000/api`, then run `npm run test:browser`. The test starts and stops its local API/frontend and creates/removes synthetic data. It requires a migrated disposable database.

## Dependency review and remaining limitations

Patched the existing upload path using compatible Nest 10 / body-parser 1.20.9 / Multer 2.5.0 / qs 6.16.1 dependencies. Added a code-based Multer exception filter because newer error messages differ from Nest 10's message matching. Scoped overrides update file-type to 21.3.2, unzipper to 0.12.5 and uuid to 11.1.1. Web PostCSS is 8.5.34.

The final `npm audit --omit=dev` result is **0 findings for the web app**, and **12 findings for the API dependency tree (5 high, 7 moderate)**. This is not a clean audit result. Remaining findings concern Zod 3, the unused Nest SSE path, Prisma CLI/config dependencies and archiver/glob. Current Zod array paths have explicit prechecks, workbook exports append in-memory data rather than user-controlled directory globs, and no SSE endpoints were found. These are scoped mitigations/reachability observations, not fixes to the affected upstream packages. Schedule compatible Nest/Zod/Prisma/archiver upgrades as a separate verified change; do not run `npm audit fix --force` across framework majors.

Relevant upstream evidence: [body-parser advisory](https://github.com/expressjs/body-parser/security/advisories/GHSA-27r3-jxmh-p828), [Multer changes](https://github.com/expressjs/multer/blob/main/CHANGELOG.md), [Nest SSE advisory](https://github.com/nestjs/nest/security/advisories/GHSA-36xv-jgw5-4q75), and [Zod early collection-size checks](https://github.com/colinhacks/zod/pull/6652).

Live Microsoft Entra/Graph calls, hosting deployment, production migrations, backup/restore and production load tests were not performed. Existing Microsoft authentication code and the other product modules are retained. Entra login is not a claim that Graph ingestion has been completed. Existing non-blocking frontend warnings concern the two lockfiles and a CSS `end` value.

## Release handoff and next step

1. Review this branch and the residual dependency findings. The live main branch and production database have not been changed by this checkpoint.
2. In the intended staging/hosting environment, install the committed lockfiles, generate Prisma and apply `npm run db:deploy` **before** starting the new API/web version. The migration is additive; do not reset the database.
3. Verify login, membership isolation, one small workbook import/export and the existing Microsoft sign-in against the deployment's real configuration, then promote the reviewed version through the existing deployment process.

Repository access was available. Production deployment credentials and database access were not supplied in this task environment. The implementation is reviewable in git; live rollout and the broader authentication/Graph/operations roadmap remain separate work.
