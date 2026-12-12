# Discussion deletion and account retirement

December 12, 2026. Branch `fix/deep-discussion-retirement`, implementation `31cbc1211b45ed185b219d392aa231e42c31c48a`, based on `a9d2b4c`.

## Current behavior

In `server/app.ts`, both authorized deletion paths clear reply parent links only within discussions being removed, then delete the selected posts in the same SQLite write transaction. The post foreign key still removes the replies. This keeps deletion independent of thread depth and preserves existing cleanup for search, publication receipts and reply interactions. Retirement still leaves blank placeholders for the retiring author's replies on other people's posts. A failed transaction restores the original links.

The API, authorization, schema v7 and release gates are unchanged. Limiting future thread depth would leave existing discussions unresolved. The extra update visits replies by post using the existing `replies_order` index and skips root replies. Very large discussions can still occupy the single writer. Compare a child-key index on `(post, parent)` against storage and write costs before considering a migration. Logical deletion says nothing about historical backups.

## Local evidence and next step

On Node 24.22.3 with disposable in-memory databases, both new deep-thread HTTP cases in `tests/reply-interactions-lifecycle.test.ts` failed against the baseline and passed after the change. The suite checks unrelated threads, a synthetic interruption, ownership, receipts, votes, reactions, FTS integrity and foreign keys. The four focused suites passed 42/42 serially with standard timeouts. An earlier parallel run timed out in an unrelated Argon2 test. Strict checks passed.

```sh
npm test -- tests/reply-interactions-lifecycle.test.ts tests/anonymous-publishing.test.ts tests/reply-interactions-http.test.ts tests/app.test.ts --maxWorkers=1
npm run check
```

Obtain independent review and run full verification on the combined commit before integration. No deployment or recovery authorization follows from these tests.
