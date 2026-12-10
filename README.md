# Product OS 2.0

Product OS connects requests, requirements, action points, delivery and outcomes in one organisation-scoped workspace. The current release is **v0.47.1 — team conversations and connected work**. The original single-file functional reference remains at `legacy/Product OS.html`.

## Current application

- **Plan and build:** product overview, feedback, requirements, backlog/RICE, linked action points, owners, dates and comments.
- **Import together:** a compact workbook for requirements, action points, comments and feedback, with preview, validation and safe updates. The template retains **Problem** and task **Start date**.
- **Release carefully:** completing every shared action point under a requirement prepares one release draft. Readiness checks and unfinished linked work still gate publication.
- **Follow your work:** accurate My Work queues, approvals, personal tracking, activity links and organisation-wide notifications.
- **Communicate:** product conversation topics, named mentions, reply following, read state, linked records, resolve/reopen and optional verified email alerts.
- **Measure and inspect:** directional metrics, weekly digest, audit history, initiatives, analysis registers, evidence, test cases, UAT, benefits and deployment records.
- **Access:** local authentication, optional Microsoft Entra sign-in, organisation membership and role enforcement. Private task and personal-record restrictions apply to linked views.

The approved layered workspace design is preserved. Team conversations are native to Product OS; external Microsoft Teams chat was not added in this release.

## Technology and local setup

Node.js **24**, TypeScript, a NestJS modular monolith, PostgreSQL 16+, Prisma 6, and Next.js 15 / React 19. API and web application remain separate deployable projects from this repository.

1. Copy `.env.example` to `.env`. Configure the local database, a strong unique `JWT_SECRET`, and the exact web origin in `CORS_ORIGINS`.
2. Run `npm ci` and `npm --prefix apps/web ci`.
3. Run `npm run db:deploy` to apply the checked-in migration chain, then `npm run build`.
4. Start the API with `npm run start:dev`; start the web application with `npm run web:dev` in another terminal.
5. The current web script uses port **3002**. Set the local browser API URL to `http://localhost:3000/api` and allow `http://localhost:3002` in API CORS.
6. Check `/api/health` and `/api/health/ready`.

Use `prisma migrate deploy` for an existing installation. Do not replace production migrations with `db push`. The new v0.47 migration is additive; deploy the API/migration before the web application.

## Verification

```sh
npm run typecheck
npm test
npm run verify:source
npm run build
npm run web:build
```

With a **disposable local PostgreSQL database** configured, run `npm run db:deploy` and `npm run test:integration`. Browser checks additionally require Playwright and a Chromium executable/package: `npm run test:browser` and `npm run test:communications-browser`. They start the real API and built frontend on ports 3000/3002. The communications tests replace external email with a local capture transport; they do not send mail.

Precise completed checks and remaining live-service setup are recorded in [TEAM_COMMUNICATIONS.md](TEAM_COMMUNICATIONS.md). The historical increment notes describe earlier checkpoints and do not override the current release evidence.

## Deployment and remaining work

Production has separate Vercel API (`product-os`) and web (`project-os`) projects. Browser API settings are fixed at web build time. Provider keys and job secrets belong only in the API's server environment.

Email is optional and remains unavailable until a verified sender, provider key, trusted application origin, protected recurring worker and declared 1–15-minute delivery interval are configured. Each user must then verify their address and explicitly opt in. See the complete setup in [TEAM_COMMUNICATIONS.md](TEAM_COMMUNICATIONS.md).

This release does not complete the broader account/session lifecycle. Secure cookie sessions, refresh/revocation, password recovery and invitation acceptance remain separate work. Microsoft Graph ingestion, restore drills and deployment monitoring also need their own implementation/verification; existing Entra functionality is preserved.

## Project notes

- [TEAM_COMMUNICATIONS.md](TEAM_COMMUNICATIONS.md): v0.47 decisions, files, verification, mail setup and limits.
- [WORKBOOK_RELEASE.md](WORKBOOK_RELEASE.md): the retained workbook, requirement, release and My Work workflows through v0.46.
- [API_CONTRACT.md](API_CONTRACT.md): API boundaries and routes.
- [AUTHENTICATION.md](AUTHENTICATION.md): authentication and Microsoft Entra configuration.
- [NEXT_STEPS.md](NEXT_STEPS.md): the next concrete development priorities.
