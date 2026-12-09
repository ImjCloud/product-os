# Product OS 2.0 — v0.43.0 background and surface design

Date: 9 December 2026

## Outcome

The workspace now uses a layered blue-grey canvas, navy-to-emerald page headers and coordinated tinted surfaces. The design is implemented in the local application. Real screenshots use synthetic demonstration data; no live deployment was updated.

## Design decisions

| Area | Treatment and purpose |
| --- | --- |
| Workspace background | A blue-grey base with restrained teal/indigo colour washes and a fine CSS grid adds depth around the content. |
| Page header | A navy-to-emerald banner, subtle circular decoration and a mint primary action give each page a clear visual starting point. |
| Statistics | Mint, blue, amber and lavender cards distinguish groups, with stronger top edges and matching icons. |
| Reading surfaces | Pale, opaque tinted panels, clearer borders and restrained shadows separate content from the background. Inputs retain clear light surfaces. |
| Tasks and performance | Coordinated board lanes and tinted KPI cards make sections easier to distinguish without changing the meaning of their data. |
| Sign-in and workbook | The sign-in background gains a geometric texture; the form and workbook dialog use the same surface system as the workspace. |
| Accessibility preferences | Explicit foreground colours, keyboard focus, static decoration, forced-colour support and plain print output preserve readability. No new animation was added. |

The background graphics are CSS gradients and pseudo-elements. They require no image downloads, remote fonts or new dependencies. Decorative elements do not intercept pointer input.

## Files changed

- `apps/web/app/styles.css`: shared colour tokens, canvas, headers, cards, tables, board lanes, sign-in and workbook surfaces, responsive refinements, print and forced-colour rules.
- Root and web `package.json` / `package-lock.json`: version 0.43.0; dependency versions unchanged.
- `CHANGELOG.md` and this file: release and verification notes.

No JSX, application logic, API contract, integration configuration, database schema or migration changed in this increment. The existing requirements, action points, workbook import/export, feedback, prioritisation, releases, metrics, digest and audit features remain available.

## Validation

- Final `npm run web:build`: passed compilation, type checking and static generation after the decorative icon correction.
- `npm run verify:source`: passed; 117 TypeScript/TSX files, 8 JSON files and 20 migration directories checked.
- `git diff --check`: passed.
- Initial full visual capture: 27 workflow checks, 24 viewport-width checks and 11 additional style checks passed, with no page overflow, JavaScript runtime errors or failed requests.
- Final unchanged Chromium browser regression: all 31 workflow assertions passed on a fresh runtime after the last CSS change.
- Final targeted desktop/mobile Overview recapture: 7 focused layout, icon-contrast and print checks passed, with no runtime errors. The two Overview screenshots and print diagnostic were refreshed after the final icon fix.

The additional style checks cover representative header colour contrast, plain/readable print content, and core controls under forced-colours and reduced-motion preferences. Visual review covered desktop sign-in, Overview, Tasks, Performance and workbook, plus mobile sign-in, Overview, workbook and Tasks.

Review caught and corrected a decorative spark whose child colour overrode its intended mint colour. The initial full browser regression also encountered a mobile sign-in click timeout after the desktop scenarios completed. The separate capture session had successfully signed in on mobile, and the unchanged regression subsequently passed all 31 assertions on a fresh final-build runtime. The initial timeout did not recur; its precise cause remains unproven and the failed-run log is retained.

## Evidence and limitations

The accompanying preview archive contains 24 numbered screen captures and their full-page versions, an `index.html` gallery, the capture manifest and actual validation results. Viewports are 1440px desktop, 390px mobile and 768px tablet, with original 2x screenshots retained for zooming.

Checks run in Chromium with a disposable PostgreSQL database and synthetic accounts. They are not a full accessibility audit or cross-browser certification. External Microsoft Entra sign-in and the unchanged backend unit/API integration suites were not rerun for this CSS increment. Existing non-blocking lockfile and migration-timestamp notices remain.

## Publication and next step

This is a local source checkpoint. No remote branch or live deployment was updated. The prior public GitHub publication approval blocker remains; no public write was retried.

The next UX increment should shorten the working screens: reduce repeated headings, make optional fields available through a clear details action and simplify tall task cards. Keep requirement-to-task links and the workbook download/preview/confirm path prominent while reusing this visual system.
