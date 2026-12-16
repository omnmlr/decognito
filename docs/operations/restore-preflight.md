# Offline restore rehearsal

Run `npm test -- tests/restore-preflight.test.ts` with Node 24.22 or later in the supported Node 24 line. It uses synthetic accounts, no network listener and no existing database. It cannot install a backup, start a service, change the source database or authorize a production restore.

The rehearsal authenticates **which snapshot** to inspect by comparing its SHA-256 against a currently authorized recovery point supplied by an independent reader. A digest stored with the backup proves neither freshness nor authority. The fixture’s reader is an in-memory stand-in, not an implemented protection against rollback of the real backup catalogue. No real witness reader is configured. Missing, expired, not-yet-valid or superseded points fail closed. A new generation during inspection also fails closed.

The script accepts a bounded, self-contained rollback-journal image of an **explicitly reviewed schema version** supplied by the caller, never the version the candidate claims. A historical fixture pins version 4. The API lifecycle case tests only explicitly reviewed application schemas; an unknown revision is a refusal case, not a recovery pass. Review session, credential and deletion semantics whenever a migration changes. It does not read a live SQLite file or guess whether a WAL is missing. A production capture must use a consistent method such as the [SQLite backup API](https://sqlite.org/backup.html), not a copy of the main file from a running WAL database. It authenticates the exact bytes examined, checks SQLite and foreign-key integrity, rejects credentials on retired identities and invalidates **all** sessions, including the surviving user's current session, in a disposable in-memory copy. From schema v7 it also rejects an otherwise valid snapshot that retains a retired identity’s profile-score preference. The lifecycle test confirms that a surviving user’s hidden score is still redacted in the public API. The source is untouched. The returned test handle has SQLite query-only mode enabled; that setting is a guardrail for cooperative code, not an immutable access-control boundary. A green rehearsal does not release a database to production.

## Verify layout and search before returning the stage

The reviewed versions are 4 through 9. The fixed v9 round trip verifies account-report cleanup and session invalidation when a captured stage is reopened read-only. Both the caller's expected version and the stored version must agree with the [reviewed layout](../../scripts/recovery-schema.ts). For each version the tool hashes the ordered type, name, owning table and SQL of every non-internal object in [SQLite's schema table](https://sqlite.org/schematab.html). Physical page numbers, insertion order and SQLite's own statistics do not participate. Extra or missing objects and changed SQL, including a same-name index with different columns, are grounds for private review. This is an exact layout check, not a test of SQL equivalence.

Review pins against fresh databases built with the repository's trusted migrations and supported SQLite build. The [tests](../../tests/restore-preflight.test.ts) reconstruct the v4 baseline and each published successor, including a database with optimizer statistics. Capture additionally compares its v9 pin with a fresh in-memory install. Never create a pin from a candidate, skip a mismatch, or infer a new version's retirement and credential semantics from the schema alone.

The preflight also asks [FTS5](https://www.sqlite.org/fts5.html#the_integrity_check_command) to compare each external-content index with its post or reply rows (rank 1). The SQL form uses an INSERT, so the comparison runs only in the disposable in-memory stage, not on the read-only capture source. It refuses discrepancies instead of rebuilding search. A successful capture is still only a candidate.

For the operator CLI, historical layouts, API lifecycle and independent reopen of the disposable v9 stage, run:

```sh
npm test -- tests/capture-sqlite.test.ts tests/restore-preflight.test.ts --maxWorkers=1
node --disable-warning=ExperimentalWarning labs/backup-stage-roundtrip/rehearse.ts
```

## Before any real restoration

- The operator needs a source of truth outside the backup's failure and rollback domain. It must reflect **every acknowledged deletion, credential change and other relevant write**, or fence writers so the approved snapshot cannot go stale. If it was lost, is unavailable or may itself have rolled back, remain offline. A timestamp, recent backup or matching stale sidecar is not a substitute.
- A real restore needs an exclusive promotion fence tied to that same current generation, crash recovery, an atomically installed sanitized stage and a verified failure path that never reopens the old image. Two passing reads during this rehearsal cannot close the time between the last read and a real promotion.
- This does not establish a physical retention or erasure policy for WAL, old snapshots, replicas or provider backups; does not reconstruct post-snapshot deletions or changed passwords; and is not messaging key recovery or Mutual Restore. Approve the witness topology, retention and recovery objectives before selecting production infrastructure.
