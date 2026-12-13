# Private chat candidate

Separate from shared project conversations. No external invitations, added participants, file attachments, record links or mentions. Users can message one eligible coworker in the same company. An owner or admin can read only conversations they participate in; setup-only owners and role administrators cannot access private chat. Application permissions protect chats from other app users. This is not end-to-end encryption.

The in-app private inbox shows unread messages. Pausing inbox alerts removes the chat from the new-message count but leaves its unread status visible. Opening a chat clears its unread status only up to the latest message shown. Use **Refresh private chats** to fetch new messages. Messages generate no email, push, organisation-wide alert or shared audit entry.

The sender and recipient need writable company membership to send. An existing participant downgraded to Viewer may read their own history but cannot send. Removing membership blocks the former participant from all private-chat routes. The remaining participant can read existing history but cannot send to the departed member. Re-adding the same account restores its old participant access, not access for other new joiners.

## Access audit

| Path | Private boundary |
| --- | --- |
| Directory and start | Current authenticated company membership plus sender-write and same-company recipient-write checks. Client directory contacts are not a source of teammates. |
| List, unread and text search | Database queries require the same organisation and the caller as one of the stored peers. Search returns up to 100 own threads; no message previews are returned. |
| Detail, history and cursor | Peer-scoped thread lookup precedes message retrieval. A cursor must be from that chat. |
| Reply, read status and follow | Each mutation checks the same tenant and immutable pair. A reply also checks current recipient eligibility; read updates do not consume newer messages. |
| Legacy project conversations | Existing shared conversation tables, project links, mentions, follow, previews, and audit paths have no access to the separate private models. |
| Generic notifications and delivery | Private threads are not generic notification targets. No shared notification or audit rows are created, and private-chat calls bypass the email dispatcher. The private inbox resolves its items through the peer-scoped detail route. |

Validate by building the API and running npm run test:private-chat against a migrated disposable database. To include separate browser accounts, build the web app with NEXT_PUBLIC_API_URL=http://localhost:4490/api and set PRIVATE_CHAT_WEB_PORT=4492 along with the local Playwright and Chromium paths as needed.
