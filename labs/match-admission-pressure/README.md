# When should a voluntary Match ticket start occupying a place?

Offline comparison plan, 12 December 2026. Base `ac5247efead39ac5db8f54ded76ebf46893169a6`. [#77](https://github.com/omnmlr/decognito/pull/77) ended offers immediately. [#112](../match-account-lifecycle/delayed-admission.md) held 128 identical-topic pairs but did not model mixed arrivals. Here the existing [unmounted service](../../server/match-service.ts) chooses every pair in FIFO order. Do not re-run batching or the single-topic priority bypass, change the selector, weaken either consent or enable Match.

## Before running

A deliberate preparation creates an inert ticket, not discovery. It occupies the same capacity as a waiting or paired participant, and its deadline starts immediately. Does deferring that request until someone actually submits choices help when people take time to decide? Compare the same 60 distinct fictional participants in each of 24 paired worlds per cell:

1. **Early**: deliberately prepare, then submit choices 15 seconds later. Ticket lifetime 120 s from preparation.
2. **At submission, fixed deadline**: prepare immediately before the same explicit join. Lifetime 105 s. The absolute deadline and start of discovery match Early. This is the primary contrast: no earlier inert reservation, no extra discovery time.
3. **At submission, full lifetime**: as in 2 but keep the 120 s lifetime. This sensitivity changes both the capacity cost and absolute cutoff. Do not attribute it to inert occupancy alone.

Use a 12-seat pressure case and a nonbinding 64-seat control, arrivals spread over 90 or 360 s, and prompt or delayed independent decisions at the introduction and conversation stages. Give participants a mix of explicit Shared and Anywhere choices, fixed prior blocks and voluntary exits. No speculative discovery, automatic retries, queue widening, personalized scores or new profile inputs. Every denied preparation still counts in the intended-entry denominator. A paired reservation ends on either participant's withdrawal or earlier cutoff, **not** on a successful consent.

Compare completed introductions overall and for rare-only entrants, rare wait including failures, refusals, offers, expired offers without a completed introduction, mutual conversation decisions and occupied seat time by stage. Show paired seed wins and losses. Require equality of outcomes under the first two arms without capacity pressure, apart from time in the inert stage. Reject a general improvement claim on a reversal for rare-only entrants or on aggregate gains that conceal lost introductions. This is a test of a particular timing assumption, not a forecast of human consent or advice to extend retention.

## Replay and interpretation

The [schedule](replay.ts) starts with seeded synthetic sessions on a fresh in-memory database. SQLite switches to query-only after setup. [The core](../../server/match-service.ts) itself prepares, joins, selects, checks deadlines, accepts and withdraws. The evaluator can inspect each fictional owner's own status to identify which former waiter was offered an introduction. No Match response gains a peer field. No real account, route, live queue, enrollment, measurement or persistent history is involved.

- Seeds 200001–200024 reuse the [counter-based draws](../recommendation-feedback/model.ts) across arms, loads and response profiles. Each group of ten has two rare-only Shared choices (one of eight labels), two common-only (one of three), three mixed choices, one two-common choice and two Anywhere choices (one empty, one with a common label). A synthetic block exists for each unordered pair with probability 1%. Nobody returns. This isolates pressure, not repeat-offer or exclusion policy.
- Each intended join is uniform across the specified window. Introduction decisions have an 80% yes, 10% leave, 10% silent mix. Separately, only after both introductions, conversation decisions have a 60% yes, 20% leave, 20% silent mix. A decision takes 1 to under 6 seconds for prompt, 8 to under 38 for slow. A separate 15% draw plans an exit 15 to under 75 seconds after intended join regardless of state. Exact-time ordering: expiry, exit, approval, preparation, join. Remaining ties use insertion order. No automatic approval, chat grant or peer contact follows.
- [Reference](reference.tsv) counts **people**, not pairs or actions. Each row covers the same 1,440 intentions, 288 rare-only. Introduced and both count milestones ever reached; later exit does not erase an earlier milestone. Expired-offered and expired-introduced count those expiring in that stage; withdrawn includes a departing person's released peer. Occupancy columns are seconds in each stage per intended person. Rare wait is time to introduction from intended join, charging the full 120 seconds for every failure including refusals, not observed time in line. Wins/losses compare numbers introduced with Early in paired worlds; ties omitted.

### Initial grid

At 12 seats, fixed-cutoff deferral reduced refusals in all four scenarios. In the 360-second prompt case introductions rose from 632 to 722, including 80 to 102 rare-only. But in the 90-second slow case, 206 to 232 introductions hid **34 to 32 rare-only** (5 seeds better, 6 worse) and **50 to 44** reaching both conversation decisions. There were more rare offers (47 to 52). At 64 seats Early and fixed matched on all aggregate outcomes except inert time, as checked for every seed. An extra 15 seconds is not free: with 360-second prompt arrivals at 12 seats, full lifetime raised refusals from 154 to 200 versus fixed. These are conditional examples, not evidence to choose production timing.

### Holdout plan

Check whether the small rare-only and both-stage reversals persist over **240 fresh seeds (300001–300240)** with 12 seats and 90-second arrivals, comparing Early and fixed for both response profiles. Report this separately; never treat a change in direction as proof every population benefits. Add a short exact-service trace illustrating how earlier access by one shared-interest entrant can displace a compatible pair. Keep the gate closed.

### Holdout and decision

The two small pooled reversals **did not persist**. In the [holdout](holdout.tsv), each arm had 14,400 intentions, of which 2,880 were rare-only. For slow decisions deferral brought refusals down from 10,223 to 9,780. Introductions rose from 1,978 to 2,206, rare-only from 220 to 260, and both conversation decisions from 566 to 620. Yet 54 of 240 worlds lost introductions overall and 34 lost rare-only introductions. With prompt decisions, 125 worlds gained and 51 lost introductions overall; rare-only introductions rose from 311 to 387 in aggregate. More entrants also expired at the offer stage in both holdout comparisons. None of these observations measures consent quality or satisfaction.

**Keep FIFO and both explicit decisions. Do not set live ticket timing from this.** Test choice submission as a place to request an inert ticket in a future isolated interaction rehearsal. An admitted person's remaining decision window matters independently of capacity. A [five-entrant trace](../../tests/match-admission-pressure.test.ts) shows displacement even without changing deadlines: a first pair leaves at second 20. An incompatible person refused at second 10 under Early can enter at second 25 under fixed. Now only one member of a compatible pair fits at seconds 40 and 41. Both schedules refused one person, but only Early introduced that pair. Do not bypass blocks or alter choices to mask this cost.

The scripted choices are independent of partner, delay and queue conditions. Everyone intends to join; no one abandons before submitting. The exact same 15-second preparation interval for everyone prevents changing relative order, not just idle time. Real interruptions, variable preparation times, uncertain acknowledgements, network contention, repeated participation, anonymous safety controls and long-term retention remain out of scope. See [the account-lifecycle fixture](../match-account-lifecycle/README.md) for distinct revocation coverage. A live release needs separate review and authorization.

## Reproduce

On Node 24.22+ with the locked dependencies (local measurement on Node 24.24.0), from the repository root:

```sh
node --disable-warning=ExperimentalWarning labs/match-admission-pressure/run.ts | diff -u labs/match-admission-pressure/reference.tsv -
node --disable-warning=ExperimentalWarning labs/match-admission-pressure/run.ts --holdout | diff -u labs/match-admission-pressure/holdout.tsv -
node_modules/.bin/tsc -p labs/match-admission-pressure/tsconfig.json
node_modules/.bin/tsc -p tsconfig.json
npm test -- --maxWorkers=1 tests/match-admission-pressure.test.ts tests/match-delayed-admission.test.ts tests/match-account-lifecycle.test.ts tests/voluntary-match-service.test.ts tests/voluntary-match-exclusion.test.ts
```

The targeted Vitest command exercises the exact traces and a reproducibility sample. The two separate commands above rebuild every aggregate from the core, including the 64-seat control assertions. Synthetic sessions and opaque tickets use ordinary random values; no random token determines priority or appears in the tables.
