# Delayed bilateral choices at the FIFO limit

Test-only supplement to [the account fixture](README.md) and [the core](../../docs/engineering/voluntary-match-core.md), based on main `73d8637ad7493eb9cb18c65630d07e16e636d23e`. [#77](https://github.com/omnmlr/decognito/pull/77) compares priority on synthetic arrivals and closes offers immediately. Here the ordering stays FIFO, compatible pairs remain reserved and decisions arrive later. **The decision mix and times are scripted, not estimates of human behavior or suggestions for production defaults.**

Run on Node 24.22+ with locked dependencies:

```sh
npm test -- --maxWorkers=1 tests/match-delayed-admission.test.ts tests/match-account-lifecycle.test.ts tests/voluntary-match-service.test.ts tests/voluntary-match-exclusion.test.ts
```

## What the assertions establish

- Single-process in-memory SQLite, explicitly submitted shared music only. Seed sessions as in the service tests; no bulk registration. At 255 entrants there are 127 reserved pairs and one waiting entrant. Number 256 completes pair 128; number 257 gets generic unavailable at preparation, without any automatic admission. No queue depth or refusal cause is returned.
- 96 of the 128 pairs have one introduction acceptance at +400 ms. By +999 ms, 64 of those obtain **both** introduction acceptances; 32 of those 64 separately reach mutual willingness to converse. The other 32 have no conversation decisions. Repeating the first introduction confirmation after the second arrives never advances conversation. Of the 64 pairs still offered, 32 have one confirmation and 32 have none. All 256 places remain occupied across these stages.
- At +1,000 ms all 32 late second confirmations return unavailable and all 256 original sessions see idle. The last ticket was prepared 20 ms later, but its older partner's cutoff binds. The previously refused owner must explicitly prepare and join. At +1,001 ms the younger stale ticket cannot join or confirm. Fresh explicit entry can pair with the waiting owner.
- Separate two-seat rehearsal through the existing account fixture: ordinary leave, committed block then unblock without polling, and session logout close reservations. No delayed action restores one. A 2,000 ms process-local exclusion survives logout and reversed entry by another existing session. Reentry after the exclusion expires still requires deliberate new tickets. The private test envelope checks same origin, 4,096 bytes before decoding, strict action keys, generic denial, session isolation, owner-only response shapes and no-store. It is not a streaming request limit, deployed transport or API proposal.

The gap between 128 prompt offers and 64 completed introductions demonstrates **why offers cannot stand in for introductions**. It does not establish a conversion rate, safe retention period, population size, matching quality or service throughput. No route, messaging grant, reporting path, durable exclusion, analytics or client change. No launch or retention decision follows from these observations.
