# Settle uncertain private relay operations

This runbook is for **isolated loopback QA** on the dedicated Synapse relay.
Keep public registration paused and deployment disabled. Use disposable
accounts and private operator records. Do not expose the Synapse listener
or its administrative interface.

## Stop, then establish the exact outcome

1. Keep the test cohort bounded and name a duty operator. Track counts of
   unresolved attempts and the age of known cleanup jobs, without recording
   message content. On a new unknown outcome or overdue cleanup, stop new
   messaging admissions, alert that operator, and keep affected holds closed.
   Stop the preview if admissions cannot otherwise be paused. The sweep
   interval is not a cleanup guarantee.
2. Establish that the original writer is quiescent: stop new application
   admissions and confirm the dedicated Synapse writer has drained or stopped.
   A client timeout, disconnect, empty list, missing alias, or restart by itself
   does not prove the original operation never committed.
3. Use the protected attempt record and trusted provider evidence to identify
   the exact device or room. Do not retry an unresolved operation, restore a
   revoked generation, or edit the state database manually. A new enrollment,
   where a separately verified recovery path allows it, requires a new
   generation, fresh password confirmation, and peer device verification.
   If no supported settlement procedure applies, keep the hold closed.

The app's namespace-scoped relay credential is not a Synapse admin
credential. Automatic leave and exact device cleanup are ordinary lifecycle
actions, not evidence that an uncertain upstream request has settled. A lost
room-create response before invitation may leave an initiator-only room;
uncertainty after a peer invitation may leave relationship metadata.

For a quarantined **device** with an exact known identity, see the
[offline device recovery procedure](private-device-recovery.md). It only
changes the disposition after positive deletion of that exact device; it does
not settle unknown room creation or restore a revoked device.

## Operator-only purge of a known room

Only the isolated Synapse operator may use the
[Synapse Delete Room API](https://element-hq.github.io/synapse/latest/admin_api/rooms.html#delete-room-api).
That credential must remain outside Decognito, its browser, and its logs.

1. Confirm the exact, positively identified room and that the writer is
   quiescent. Do not purge on a guessed match or a missing lookup.
2. Request an exact-room deletion with purge enabled. Confirm and retain the
   terminal success receipt privately. Check promptly: Synapse's deletion
   status is available only for a limited time and can disappear on restart.
3. Record only the lifecycle result. Leaving ends membership but does not purge
   the room. A successful purge is logical deletion on the live relay, not
   verified erasure of backups, journals, logs, or browser copies.

Independent loopback QA on the pinned Synapse 1.167.0 relay confirmed this
sequence for one disposable non-federating room. A separate operator obtained
the exact deletion's completed status, then the room lookup returned 404.
The 404 was a follow-up observation, not the proof of deletion. This run did
not resolve an unknown prior attempt, test deployed infrastructure, or verify
physical erasure.
