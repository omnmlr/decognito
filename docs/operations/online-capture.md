# Make a local, unpromoted SQLite candidate

Use this only on an **authorized** source and destination. A database copy contains private information, password verifiers and session-token digests. The tool does not encrypt, sanitize or authorize keeping, copying or restoring it. Do not point it at personal or production data for a rehearsal.

On a supported Node 24 Linux host, supply the existing database and a **separate, already-created, empty** 0700 directory. Both paths must be canonical and absolute. The source, any present SQLite sidecars, and both containing directories must be owned by the invoking user and inaccessible to group/others. Use a local filesystem supporting SQLite locking, hard links and directory fsync. The directory hierarchy must be controlled by the operator or root; root-owned sticky temporary directories are accepted. Do not allow another process with the same privileges to change or replace these paths while capturing.

```sh
node --disable-warning=ExperimentalWarning scripts/capture-sqlite.ts --check /absolute/private/live.sqlite /absolute/private/empty-capture
node --disable-warning=ExperimentalWarning scripts/capture-sqlite.ts --capture /absolute/private/live.sqlite /absolute/private/empty-capture
```

The check opens the source **read-only** and verifies the published v7 schema shape, logical size (16 MiB maximum), SQLite integrity, foreign keys, and the checked retirement invariants. It writes nothing to the destination and is not a reservation. SQLite may use normal locking/shared-memory bookkeeping on a live WAL source. The command never migrates the source or changes its rows or journal mode. It intentionally refuses unknown or customized schema layouts.

Capture pins a read snapshot, uses SQLite's [Online Backup API](https://sqlite.org/backup.html) rather than copying the main file, switches only the isolated copy to rollback-journal format, and checks it before exposing the final name. The resulting directory contains one owner-private file, `candidate.sqlite`. An existing candidate or leftover staging marker is a refusal, not an invitation to overwrite. Ordinary errors before publication remove this invocation's staging files where possible. An abrupt stop can leave a private `.capture-pending` directory; after publication, a candidate may also exist even if the caller never received success. Keep an ambiguous result isolated and inspect it privately; never resume a partial capture or promote it. No guarantee for failing disks, simultaneous privileged changes, network filesystems or cross-host custody has been established.

Capture is **not restore**. All source sessions, including those valid at capture time, remain in the raw copy. The artifact is not proof of current authorization, deletions, revocations, or physical erasure. There is no catalogue, scheduler, witness sidecar, automatic retention, external transfer, or service activation. Follow the separate [offline restore gates](restore-preflight.md); without an independent current recovery authority and a separately validated promotion fence, stay offline.
