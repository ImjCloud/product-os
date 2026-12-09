# Product OS 2.0 — v0.42.0 design refresh

Date: 9 December 2026

## Outcome

The existing Next.js workspace has a shared navy, teal and light neutral visual system. This is an implemented local source checkpoint, with screenshots from the running application and synthetic demonstration data. It has not been published to the live site.

## Design decisions

| Area | Decision and purpose |
| --- | --- |
| Navigation | Deep navy (`#142a35`) sidebar with a teal selection marker, consistent local SVG icons and readable labels. Existing navigation groups remain available. |
| Primary actions | Teal (`#0f766e`) buttons and links establish a consistent action colour. Secondary actions use white surfaces and restrained borders. |
| Backgrounds | Light neutral (`#f3f6f7`) workspace with a subtle teal wash, white panels and soft shadows. The sign-in page uses a navy/teal background and a separate light form surface. |
| Typography | A system font stack replaces the remote font request. Headings, labels, supporting text and numbers have a consistent hierarchy. |
| Status | Soft neutral, teal, red and green board backgrounds distinguish states. Text labels accompany status colours. |
| Forms and tables | Consistent spacing, input borders, readable placeholder text and contained horizontal scrolling for wide tables. |
| Responsive behaviour | Card and form grids adapt to small screens. Below 800px the sidebar becomes a drawer with an explicit menu button. |
| Keyboard access | Visible focus indicators, a skip link, drawer focus entry and containment, Escape/backdrop closing, focus restoration and body-scroll cleanup. Reduced-motion preferences are respected. |

The visible primary task page uses **Tasks** consistently with its existing navigation label. Status choices are easier to read while preserving their original submitted values. No new dependency was introduced.

## Files changed

| File | Change |
| --- | --- |
| `apps/web/app/styles.css` | Shared colour tokens, typography, forms, navigation, cards, tables, dialogs, module styling and responsive rules. Existing stylesheet expanded into readable rules. |
| `apps/web/components/Workspace.tsx` | Local icons, sign-in presentation, readable labels and responsive drawer behaviour. |
| `apps/web/components/Icon.tsx` | Small typed SVG icon component used by the workspace. |
| `test/workbook-browser.mjs` | Updated selectors for displayed labels; added mobile navigation, layout and sign-out regression coverage. |
| Root and web `package.json` / `package-lock.json` | Version updated to 0.42.0; dependency versions unchanged. |
| `CHANGELOG.md` and `DESIGN_REFRESH.md` | Release and verification notes. |

Existing API paths, database models, organisation access controls and server-side integrations were not changed by this design increment. The workbook, requirements, tasks, feedback, RICE, release readiness, metrics, digest and audit workflows remain in the application.

## Checks actually completed

| Check | Result |
| --- | --- |
| `npm run web:build` | Passed after the final UI changes; production compilation, type checking and static page generation succeeded. |
| Web TypeScript `--noEmit` | Passed after the drawer focus fix. |
| `npm run verify:source` | Passed: 117 TypeScript/TSX files, 8 JSON files and 20 migration directories. |
| `git diff --check` | Passed. |
| Database preparation | All 20 existing migrations applied to disposable PostgreSQL 16.16. |
| `test/workbook-browser.mjs` | Passed: 31 Chromium workflow assertions. |
| Design capture workflow | Passed: 27 workflow assertions and 24 viewport-width checks. |
| Browser runtime | Zero JavaScript errors and zero failed requests during the capture session. |
| Screenshots | 24 numbered viewport captures plus 24 full-page variants; all PNGs decoded successfully. |

Browser coverage includes local sign-in, Overview links, template download, invalid import rejection, preview without database writes, confirmed import, requirement/task links, owner and due-date persistence, discussions, manual linked task creation, duplicate import protection, viewer restrictions and private-task visibility. Mobile coverage includes opening the drawer from the keyboard, focus entry, Tab/Shift+Tab containment, Escape and backdrop closing, restoring focus, closing after navigation and signing out without leaving scrolling locked.

The first browser run found a drawer focus-entry timing issue. A cancellable animation frame and immediate CSS visibility change fixed it; the final build and complete browser rerun passed. The browser, API and web servers were stopped afterward. The disposable database was stopped and removed, and ports 3000, 3002 and 55432 were confirmed closed.

## Evidence and limits

The accompanying design preview archive contains the screenshots, a local `index.html` gallery, `manifest.json` and `validation-results.json`. Captures cover 1440px desktop, 390px mobile and 768px tablet viewports. They are real application captures using synthetic data, not mockups.

This increment was tested in Chromium. Safari, Firefox, screen-reader behaviour and external Microsoft Entra sign-in were not exercised. The unchanged backend Jest and broader API integration suites were not rerun for this visual increment; their prior results are documented in `WORKBOOK_RELEASE.md`. Do not interpret this release as a new full security or production-readiness certification.

The existing build warning about multiple lockfiles and source-check warning about duplicate migration timestamp prefixes remain. No migrations or dependency versions changed here.

## Publication and next step

This checkpoint is local. No remote branch or live deployment was updated. The earlier public GitHub write was rejected by automatic approval review because public publication had not been explicitly authorised; this increment does not retry that action.

The next UX increment should shorten the everyday path through the product: reduce repeated page headings and always-visible task controls, put optional fields behind a clear details action, and review overlapping navigation destinations. Keep the requirement-to-task relationship and workbook download/preview/confirm flow prominent. Preserve the existing endpoints and access checks, then repeat the affected browser flows before deployment.
