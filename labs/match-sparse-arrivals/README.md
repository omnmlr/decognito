# Immediate offers for volunteers with few choices

**Offline checkpoint, 12 December 2026.** Branch `lab/match-sparse-arrivals` starts at `a9d2b4cdfafc63ff883037a154f1b6de77733776` (#71). Changes stay in this lab and its [Vitest checks](../../tests/match-sparse-arrivals.test.ts). Keep Match disabled. No API, client, social graph, real identities or product policy change.

## Question and comparison plan

Can we improve the chance of an offer for rare single-interest entries without delaying the entire queue? The [retained MATCH-DWELL-HOLDOUT result](../../docs/handoffs/2026-12-11-research-index.md) found batching hurt rare-interest offers in all three tested regimes. Do not re-run that private experiment. Keep [immediate FIFO](../../docs/engineering/voluntary-match-core.md) and the existing largest shared overlap arm as controls.

Try a single bypass. On each explicit join, if the first eligible waiter has multiple choices or chose Anywhere, allow the second eligible waiter to go first if they required one explicit topic. Protect the skipped ticket from another bypass. No delay, topic frequencies, identity history or future arrivals in the priority rule. Fewer labels might predict fewer alternatives, but a common single topic can displace a rare combination. The unit is an offer to a ticket. Neither an introduction nor agreement to converse follows from it.

Replay identical synthetic arrivals across policies with a fresh queue each time. Test quiet, steady and bursty arrivals plus a concentration stress. Compare the share of rare-only visits offered, total offers, infrequent participants, displaced broader choices, prompt offers, queue time including failures, repeat pairings and work per arrival. Report paired variation. Examine the cost of voluntary [temporary exclusions](../../docs/engineering/match-only-exclusion-fixture.md) separately. Reject changing the selector on a pooled gain that masks cohort or scenario losses.

## Reproduce

Use Node 24.22.3 and the locked dependencies from the repository root. The generator and report use no network, package or real input. The tests use the native in-memory service with synthetic sessions.

```sh
node labs/match-sparse-arrivals/run.ts
node_modules/.bin/tsc -p labs/match-sparse-arrivals/tsconfig.json
node_modules/.bin/tsc -p tsconfig.json
npm test -- tests/match-sparse-arrivals.test.ts tests/voluntary-match-service.test.ts tests/voluntary-match-exclusion.test.ts tests/match-account-lifecycle.test.ts
node_modules/.bin/prettier --check labs/match-sparse-arrivals tests/match-sparse-arrivals.test.ts
```

[simulation.ts](simulation.ts) uses 64 seeds (`17011 + 7919i`, i from 0 to 63) per regime. Each world contains eight waves of 50 visits. Forty accounts join once per wave and ten different infrequent accounts join once each. Arrival times are uniform over 1,800, 360 or 60 seconds, with 120 seconds between windows. Preparation and join coincide. One quarter of visits plan to withdraw after 10–69 seconds, the rest time out at 120 seconds. All offers close immediately with no requeue. This isolates selection from response latency and keeps capacity nonbinding.

Every ten accounts include two single-topic Shared requests drawn from eight rare topics, two from three common topics, three mixed pairs, one two-common request and two Anywhere (one empty and one with a common topic). The concentrated burst redirects two of the three mixed requests to art alone. Each account repeats its own choice. Blocks are drawn at 1% per unordered pair. A Shared participant always requires an explicit intersection. Neither account activity nor rarity enters the priority rule.

In `avoid=0` no one requests an exclusion. In `avoid=1` each visit has a preassigned 20% chance of requesting one if offered. Either participant's request prevents this unordered pair for an hour from the offer. At most 200 pairs occur per world, inside the service fixture's 256-rule limit. Repeats after expiry or without a request are possible. These are separate synthetic behaviors. Never ignore a requested exclusion to improve coverage.

[run.ts](run.ts) rebuilds the [aggregate reference](reference.tsv). Each row covers 25,600 visits including 5,120 rare-only visits. All, rare, multi-topic, Anywhere, once-only and frequent rates are percentages of visits offered within each group. `by30` and `rareBy30` count offers within 30 seconds out of all and rare-only visits respectively. Seconds average time to offer or exit over all visits. Repeat is the percentage of offers involving a previously offered pair in the same world. Only the evaluator keeps complete synthetic pair history. Scans count waiting candidates inspected per arrival, excluding expiry, eligibility cost and database work. The last columns compare each seed's rare coverage to its same-setting FIFO baseline, counting strict wins and losses and giving the range in percentage points. Seeds are reused across scenarios. No population inference follows.
