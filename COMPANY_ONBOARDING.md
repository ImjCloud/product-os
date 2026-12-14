# Company onboarding

The standard Product OS signup creates an account, not company access. A personal workspace remains usable for personal projects, but it cannot add teammates or issue a join link. Existing workspaces retain their original access and data.

## Approve a company owner

1. The designated owner signs in at **Set up a company workspace** and sees their Product OS account ID.
2. The Product OS operator verifies the named person’s authority with the company through a trusted channel, then adds that existing account ID to the server-only `COMPANY_SETUP_OWNER_IDS` setting (comma-separated). Never approve a name or claimed email alone. An empty setting allows no new company owners.
3. That person creates the company workspace. They land on **Organisation & team**. Removing temporary approval afterwards prevents that account from creating more company workspaces without affecting the organisation it already owns.

## Add employees

1. An Organisation Owner or Organisation Admin generates a seven-day join link on **Organisation & team**. Copy it to the approved recipients. Only the generated link is usable; replacing or revoking it prevents new requests.
2. A recipient opens the company link and signs in or creates an account with their work email. **Request to join** opens a company waiting page. Until approved, they are not a member and do not get company projects.
3. The owner or admin receives an in-app notification. Refresh the queue, verify the person and work email through the company, and select a job function before approving. Local account email is not necessarily verified; do not assume ownership of the address.
4. The approved employee opens the role’s view directly. Executive goes to the Executive Dashboard, staff to My Work, and analysts and managers continue in the project workspace. The role is scoped to that organisation.
5. Only the Organisation Owner can appoint an Organisation Admin or restricted Role Administrator. A restricted Role Administrator manages existing members’ job functions and does not add members or gain access to project work.

No automatic invitation email or mail provider setup is included. Keep pending approvals, the operator setting, and the data migration separate when rolling out the feature. Use a clean synthetic database for the first hosted rehearsal.

## Verification

Run `npm run build`, `npm run web:build`, and `npm run test:company-browser` with a disposable local PostgreSQL database migrated by Prisma. The browser harness expects the web app to use `http://localhost:3000/api` and Playwright to be available. The harness sets operator approval only for its synthetic owner and uses no external mail.

### Inviting someone to create a separate company

A Product OS operator can open **Company workspace → Invite a new company owner**, enter the recipient’s verified work email, confirm that they are authorised, and copy the company setup link. Deliver that link privately to the exact work email address entered. A successful redemption proves possession of the operator-delivered link; it does not mark the account email verified for unrelated notification settings. The recipient signs in or creates an account with that same email and can create one independent company within 72 hours. It is not a team join link and does not grant access to an existing company or the ability to issue further setup invites.

For a deployment, `COMPANY_SETUP_INVITER_IDS` identifies the small set of platform operators who can generate setup links. Set it once per environment, not per customer. The existing owner allowlist remains available, and sending invites is manual. Use the app's separate team join link after the new company exists.
