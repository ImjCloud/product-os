# Organisation & Team — Phase 1

Date: 10 December 2026. This is the first focused section in the section-by-section Product OS usability review.

## Product position

Product OS is primarily a connected business analysis, product and delivery workspace for individual practitioners, project teams and small/midsize organisations. It can coordinate multiple products in one organisation, but large-enterprise readiness requires separate identity, recovery, permission and operational verification. User-count ranges are product-fit guidance, not load-test limits.

## Simple hierarchy

**Organisation** — an access and membership boundary. A person can belong to multiple organisations and switch between them.

**Project / Product** — the delivery space within one organisation. Each has requirements, shared action points, releases, feedback, conversations, analysis and reporting. The UI uses one project/product selector, not two duplicate entity types.

**Work** — requirements link to action points and planned releases. My Work and notifications connect people to their existing records. There is no compulsory department, team, programme or portfolio level between organisation and project; a new hierarchy should be justified by a real workflow.

## Access levels (current implementation)

| Role | Member admin | Rename organisation | Shared product work | Shared views |
| --- | --- | --- | --- | --- |
| OWNER | Full, except existing owner-transfer operations | Yes | Edit | Read |
| ADMIN | Add/remove/change non-owner non-admin members; owner handles admins | No | Edit | Read |
| PRODUCT_MANAGER | No | No | Edit | Read |
| CONTRIBUTOR | No | No | Edit | Read |
| VIEWER | No | No | No | Read |

PRODUCT_MANAGER and CONTRIBUTOR currently have the same shared-write permission. This is deliberate transparency: do not imply per-feature role restrictions that are not enforced. Personal/private work retains its own access rules; conversation read/follow remains available to viewers.

The application does not yet support email invitations, organisation ownership transfer or department-level roles. Members must already have Product OS accounts. No billing tiers, arbitrary role builder, or extra screens are introduced.

## Completed phase-one improvements

- Use **Organisation & team** within Settings; this remains available before creating a project.
- Clarify Organisation versus Project/Product labels in navigation and onboarding.
- Put organisation naming, team directory, role guidance and adding existing users in one compact screen.
- OWNER can rename the organisation without changing its stable slug, existing project links or access boundary.
- A non-owner can leave their own organisation without deleting the organisation or its projects.
- Continue to protect the OWNER from removal or resignation through this flow. There is no ownership-transfer shortcut.
- Existing owner/admin restrictions on adding, promoting and removing members remain enforced server-side.
- Record audit entries for name changes and departures; do not create duplicate audit entries for an unchanged name.

## Operational considerations

Removing or departing members does not delete historical records. Existing assignments may still reference the departed person; managers should review and reassign them. The next organisation increment can make that review easier without silently editing assignment history.

To test: create two organisations, switch between them, rename one as its OWNER, verify the slug stays stable, change the role of another member, check VIEWER edit restrictions, let a non-owner leave, and confirm they cannot access the old organisation's API routes. Test on an organisation with no projects as well as one with several projects.

## Next focused section

After Organisation & Team acceptance testing, review **Projects & Products**: creation, lifecycle, ownership, archived records, project membership needs and quick navigation. Do not add an extra layer of Team or Department unless a clear workflow requires separate scoping. Identity recovery, invitation acceptance and stronger session lifecycle remain cross-cutting security work and should receive their own verified release.
