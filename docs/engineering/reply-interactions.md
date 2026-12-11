# Reply interactions: backend proposal

Reviewable prototype only. Neither the HTTP router nor the production migration runner references this module or schema. Tests apply the named SQL to an isolated copy of the current SQLite schema. Reserve a numeric migration only when the other schema work is reconciled; no schema version is advanced by this proposal.

## Proposed API

- `PUT /api/v1/posts/:id/replies/:reply/vote` with `{"value": -1 | 0 | 1}`. Set a private vote to −1 or +1. Zero removes it. As on posts, the author cannot vote for their own reply.
- `PUT /api/v1/posts/:id/replies/:reply/reaction` with `{"emoji":"👍","active":true}`. Set or remove one of 👍, ❤️, 😂, 🤔, 🎉 and 👀. Authors may react to their own replies, as on posts.
- Both writes are idempotent, return `{"ok":true}` on success and require a current session. Use the existing exact-origin, JSON body/size, UUID and session middleware; malformed values map to 400, missing/expired session to 401, unavailable targets to 404 and a self-vote to 422. The route should check sign-in before parsing and pass a session reader to recheck it inside the domain write transaction. Do not call the domain mutations inside the existing transaction-opening `write()` helper.
- Proposed summary on each live, visible reply: `{score, vote, reactions: [{emoji, count, active}]}`. As on posts, the score and counts aggregate all current interactions on that reply. Only the requesting viewer's vote and active flags appear, defaulting to `0` and `false` when signed out. No interaction identities or timestamps appear. Public aggregates are not anonymity guarantees: sparse or changing totals can permit inference. Aggregates do not change with a block between two third parties.
- An unavailable, wrong-discussion, deleted or blocked reply has no summary and cannot be interacted with. Any viewer block in either direction with either author makes the target unavailable to that signed-in viewer. Signed-out users may read public content as before. Tombstone replies retain no interactions; hard deletion cascades, and account retirement removes that account's interactions.

## Before runtime integration

Confirm the API shape with the frontend owner, add batched reads for the paginated reply list rather than a query per reply, and add HTTP route, production migration, account-deletion and browser regression tests. Make the trigger and foreign-key retention behavior part of migration and restoration review. Deliberately align authorship, lookup rules and deletion with any future anonymous reply model. This proposal does not add a public endpoint, profile statistics, voting notifications or change rate limits.
