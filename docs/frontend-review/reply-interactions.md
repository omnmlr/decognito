# Reply interactions

The discussion entry point (`/p/:id`) uses the validated [reply interaction contract](../engineering/reply-interactions.md). No messaging, anonymous-publishing, registration or deployment gate changes.

## Behavior

- Display the signed reply score, the viewer's pressed vote, and aggregate emoji counts. Do not fetch or display actor lists.
- Keep self-voting unavailable using the server's `canManage` permission, including anonymous replies. Authors may react to their own reply. Keep anonymous attribution unlinked and deleted placeholders without controls.
- Guests reach the existing sign-in flow before any write. Refetch viewer-dependent reply data when the account changes; discard superseded reads.
- Preserve the editor and keyboard focus while saving. Prevent duplicate writes without disabling the focused control. Update counts from server reads, not optimistic inference.
- If a write succeeds but the subsequent read fails, explain that distinction and offer Refresh counts. Do not send another mutation against stale counts.
- Refresh only the affected reply's displayed data, so parallel writes to different replies cannot overwrite one another. Preserve already loaded pages. When a successful read no longer includes the reply, remove the unavailable row instead of leaving actionable stale content.
- Return focus from a removed reaction chip or refresh action to the same reply's reaction trigger. If the entire row or interaction surface disappears, return to the Replies heading, but only when that removal displaced focus.

## Design and verification

The controls reuse the established post vote group, Lucide icons, Unicode reaction chips, charcoal/silver palette and contextual picker. Frequent actions have 44 px targets. The picker anchors to the interaction row rather than a potentially wrapped trigger. The design review follows DESIGN.md, VOICE.md and the pinned Anti-Slop human guidance; no replacement visual system is introduced.

`tests/browser/reply-interactions.spec.ts` exercises the real discussion route with deterministic API fixtures for pending writes, duplicate activation, write failure, post-write read failure and recovery, draft retention, focus, ownership, deleted placeholders, guest routing and 320/390/768/1440 px layouts. Existing reply-editor tests remain in the focused browser run. Backend authorization, projection, lifecycle and migration tests run in the ordinary unit/API suite.

These frontend fixtures are not a substitute for combined live API browser regression and independent rendered review before integration. No public deployment or physical-device claim is made.
