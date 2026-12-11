# Reply interactions: backend proposal

Reviewable prototype only. Neither the HTTP router nor the production migration runner references this module or schema. Tests apply the named SQL to an isolated copy of the current SQLite schema. Reserve a numeric migration only when the other schema work is reconciled; no schema version is advanced by this proposal.

## Proposed API

- `PUT /api/v1/posts/:id/replies/:reply/vote` with `{"value": -1 | 0 | 1}`. Set a private vote to −1 or +1. Zero removes it. As on posts, the author cannot vote for their own reply.
- `PUT /api/v1/posts/:id/replies/:reply/reaction` with `{"emoji":"👍","active":true}`. Set or remove one of 👍, ❤️, 😂, 🤔, 🎉 and 👀. Authors may react to their own replies, as on posts.
- Both writes are idempotent, return `{"ok":true}` on success and require a current session. Use the existing exact-origin, JSON body/size, UUID and session middleware; malformed values map to 400, missing/expired session to 401, unavailable targets to 404 and a self-vote to 422. The route should check sign-in before parsing and pass a session reader to recheck it inside the domain write transaction. Do not call the domain mutations inside the existing transaction-opening `write()` helper.
- Proposed summary on each live, visible reply: `{score, vote, reactions: [{emoji, count, active}]}`. As on posts, the score and counts aggregate all current interactions on that reply. Only the requesting viewer's vote and active flags appear, defaulting to `0` and `false` when signed out. No interaction identities or timestamps appear. Public aggregates are not anonymity guarantees: sparse or changing totals can permit inference. Aggregates do not change with a block between two third parties.
- An unavailable, wrong-discussion, deleted or blocked reply has no summary and cannot be interacted with. Any viewer block in either direction with either author makes the target unavailable to that signed-in viewer. Signed-out users may read public content as before. Tombstone replies retain no interactions; hard deletion cascades, and account retirement removes that account's interactions.

## Page reads and lifecycle coverage

The isolated `readReplyInteractionPage(db, post, replyIds, viewer)` accepts zero to 50 IDs from the actual response page. Do not pass the 51st lookahead row. One SQL statement checks the requested post, active authors, live replies and both block directions, then reads the current interactions. The result is an internal map keyed by reply ID, not an object to serialize. Keep the chronological reply order and do not attach an empty summary to a tombstone. Only the signed-in viewer’s own vote and reaction flags are personal. The database actor keys and individual interaction records are never public fields.

Synthetic tests use the proposed tables only on an in-memory fixture. Current HTTP routes create and delete replies, block an author, retire voters and authors, and delete a discussion; tests check that the private interactions follow those transitions. This is not verification of a shipped vote/reaction endpoint or a numbered migration.

## Before runtime integration

1. Rebase onto the reviewed reservation upgrade and agree migration order with the anonymous-participation change. Do not claim v4 or choose the next version just from the current draft. Reservation is not an author identity. Check compatibility with both fresh and upgraded databases, repeated opens, rollback and retention.
2. Reconcile the actual anonymous storage contract. Authorization, block checks and self-voting must use the private stored author key, not the display byline. Re-evaluate the join if actor retention or the meaning of a tombstone changes. Keep reply-interaction aggregates out of public profile attribution.
3. Confirm the API contract with the frontend owner. Integrate replies and their annotations in a consistent read snapshot; return the explicit public fields only. Have the normal router enforce origin, payload and session checks and pass a fresh session reader to the domain write rather than nesting a second transaction.
4. Add route-level and browser regressions against the integrated result, including signed-out and expired sessions, wrong discussion, unavailable targets, repeated changes and tombstones. Check the active migration and deletion/restore behavior with the final schema. No endpoint, profile statistic, voting notification or rate-limit change is activated by this proposal.
