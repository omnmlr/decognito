# Ordinary Interests: one plan for signed-in pages

Use the [page-one plan](interests-first-page.md) for **Load more** on ordinary signed-in Interests. This removes the second ranking query without changing eligibility, ranking, client behavior, schema, cache or recommendation policy. No preview, tracking or new state.

## Scope and equivalence

The changed statements are for page 2 onward, with no search, channel, author or explicit sort. Type, Solved and Unanswered remain valid filters. Guests, page 1 and other views retain their existing SQL. The same 600 newest posts at or after the 30-day cutoff are chosen globally, before filtering. A rowid is only a key inside this statement. Every post still needs its author, block, channel and post visibility checks.

The old query repeatedly joined reader preferences. Now each post's up to three tags are tested for membership in the viewer's non-null subscribed and muted sets. Any mute excludes; any number of subscriptions adds eight once. Scoring retains the signed vote sum, clipped vote contribution, exact clock arithmetic and timestamp/ID tie-break. After ordering and offset, at most 16 rows reach full projection, including the lookahead; at most 15 are expanded. The same lookahead controls `next`. Live changes between independent requests can still shift pages.

## Evidence

Compared with [ac5247e](https://github.com/omnmlr/decognito/commit/ac5247efead39ac5db8f54ded76ebf46893169a6) on Node 24.24.0, SQLite 3.54.1, Linux x64. The 432-case differential grid matched complete ordered results, including the next-page flag. Exactly 24 of 993 prepared statements changed, all eligible continuation reads. The other 969 were unchanged modulo whitespace. Another 1,680 comparisons covered pages 1, 2, 3, 10, 20, 40 and 50 under live changes to visibility, mutes, replies and timestamps, including analyzed statistics and retirement. The [route tests](../../tests/opportunity-feed.test.ts) also change subscriptions between requests and check multi-tag posts, muted tags, both block directions, hidden and visible replies, ties and final-page behavior.

[All 90 measurement summaries](../../labs/recommendation-product/continuation-runs.jsonl) are ordered by round, page (2, 10, 39), then [fixture](interests-first-page.md#synthetic-evidence). The same in-process Hono/SQLite database, synthetic account and fixed clock serve both arms. Each run checks complete HTTP JSON and no-store before timing, alternates order, discards 12 warm-up pairs, and times 80 pairs including JSON decoding. The table shows medians of the three per-run nearest-rank p50s and p95s in milliseconds, not pooled percentiles. Each row below returned 15 posts; the raw summaries also retain empty-page probes (tiny pages 10/39 and mixed/many page 39).

| Fixture            | Page | Parent p50 / p95 | Candidate p50 / p95 |
| ------------------ | ---: | ---------------: | ------------------: |
| Tiny               |    2 |    1.653 / 2.377 |       1.588 / 2.321 |
| Sparse             |    2 |    2.860 / 5.190 |       2.102 / 3.239 |
| Three tags         |   10 |    4.089 / 5.809 |       3.277 / 5.270 |
| Mixed (8 settings) |    2 |    4.988 / 7.820 |       3.479 / 5.343 |
| Many (24 settings) |    2 |    6.252 / 8.360 |       3.126 / 4.854 |
| Negative           |    2 |    6.057 / 9.370 |       5.475 / 9.907 |
| Tied               |   39 |    7.182 / 9.748 |       6.282 / 8.729 |
| Reverse            |   39 |   7.396 / 10.481 |      6.404 / 10.693 |

The median improved in 90 of 90 runs and p95 in 83 of 90. The negative and reverse cases above show that the tail did not always improve. An untimed probe saw 7,700 → 23 and 21,725 → 55 preference-flag evaluations on mixed and many. Inputs to ballot sums and visible reply counts matched throughout; a dense 600 × 64-ballot page still had 39,424 ballot inputs and 384 visible reply inputs. These count evaluations, not all SQLite operations. This is local synthetic evidence, not a production latency or throughput claim. Engagement per post remains unbounded here.

## Reproduce

Use a separate trusted parent checkout; the scripts import its code. From the candidate checkout with Node 24.22+:

```sh
git worktree add --detach ../interests-parent ac5247efead39ac5db8f54ded76ebf46893169a6
npm ci --ignore-scripts
(cd ../interests-parent && npm ci --ignore-scripts)
node --disable-warning=ExperimentalWarning labs/recommendation-product/verify-parent.ts ../interests-parent
for round in 1 2 3; do
  for page in 2 10 39; do
    node --disable-warning=ExperimentalWarning labs/recommendation-product/measure-first-interests.ts ../interests-parent --page="$page"
  done
done
node_modules/.bin/tsc -p labs/recommendation-product/tsconfig.json
npm test -- tests/opportunity-feed.test.ts tests/opportunity-windows.test.ts tests/interests-api.test.ts
```

The default measurement page is still 1. Add `--plans` to inspect uninstrumented plans. Use the historical checkout specified in the [first-page reproduction steps](interests-first-page.md#reproduce) for that older comparison.
