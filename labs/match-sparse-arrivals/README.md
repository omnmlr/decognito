# Immediate offers for volunteers with few choices

**Offline checkpoint, 12 December 2026.** Branch `lab/match-sparse-arrivals` starts at `a9d2b4cdfafc63ff883037a154f1b6de77733776` (#71). This folder only. Keep Match disabled. No API, client, social graph, real identities or product policy change.

## Question and comparison plan

Can we improve the chance of an offer for rare single-interest entries without delaying the entire queue? The [retained MATCH-DWELL-HOLDOUT result](../../docs/handoffs/2026-12-11-research-index.md) found batching hurt rare-interest offers in all three tested regimes. Do not re-run that private experiment. Keep [immediate FIFO](../../docs/engineering/voluntary-match-core.md) and the existing largest shared overlap arm as controls.

Try a single bypass. On each explicit join, if the first eligible waiter has multiple choices or chose Anywhere, allow the second eligible waiter to go first if they required one explicit topic. Protect the skipped ticket from another bypass. No delay, topic frequencies, identity history or future arrivals in the priority rule. Fewer labels might predict fewer alternatives, but a common single topic can displace a rare combination. The unit is an offer to a ticket. Neither an introduction nor agreement to converse follows from it.

Replay identical synthetic arrivals across policies with a fresh queue each time. Test quiet, steady and bursty arrivals plus a concentration stress. Compare the share of rare-only visits offered, total offers, infrequent participants, displaced broader choices, prompt offers, queue time including failures, repeat pairings and work per arrival. Report paired variation. Examine the cost of voluntary [temporary exclusions](../../docs/engineering/match-only-exclusion-fixture.md) separately. Reject changing the selector on a pooled gain that masks cohort or scenario losses.

Next implement the generator and comparison, check both controls against the unmounted service, test boundary and counterexample traces, then freeze aggregate evidence and record limitations here. Independent review is still needed.
