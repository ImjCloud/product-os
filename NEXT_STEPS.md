# Product OS — next implementation priorities

## Current checkpoint: v0.47.0, 10 December 2026

Native team conversations, mentions, reply following, linked specialist records, notification preferences and a durable email outbox are implemented. The compact workbook and automatic requirement-completion release draft remain intact. See [TEAM_COMMUNICATIONS.md](TEAM_COMMUNICATIONS.md) for verified checks and live-service limits.

## 1. Activate and verify optional email delivery

Configure the API's verified Resend sender and server-only key, plus a recurring authenticated delivery job every 1–15 minutes. Observe successful scheduled calls before setting `NOTIFICATION_DELIVERY_INTERVAL_MINUTES`. The default is off; each user verifies their address and chooses whether to enable alerts.

Next acceptance check: use an authorised test recipient, trigger one real mention, confirm provider acceptance and inbox receipt, interrupt/recover the runner, and verify that retry creates no duplicate. No live email delivery is claimed by the local capture tests.

## 2. Complete account access and recovery

Replace browser-held bearer tokens with secure HttpOnly cookie sessions, add CSRF handling and session revocation, then password recovery and invitation acceptance. Preserve organisation guards and the existing Entra account-linking flow. Start with a tested session adapter so existing screens keep working throughout the migration.

## 3. Check operation under realistic usage

Measure conversation/inbox polling and delivery backlog with representative workspace sizes. Establish backup/restore evidence, a delivery-backlog alert and runtime error monitoring. Keep the current bounded queries and batches; adjust limits only from measured need.

## Product boundary

Keep one Conversations destination and the existing Notifications preferences. Native chat is product-scoped and workspace-visible. Direct messages, attachments, typing indicators, external Teams integration and additional notification screens are outside this increment. Revisit them only for a demonstrated workflow need.
