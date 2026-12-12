# Ordinary Interests: first-page query

This is a query-plan change, not a new recommendation policy. It applies to signed-in Interests page one without an explicit sort, text search, author or channel. Type, Solved and Unanswered filters still apply. It does not enable the opportunity preview, change Feed Off, add collection or change any API field, cache or schema.

## Why the selected page is exact

- The inner ordered scan selects the same newest 600 posts on or after the 30-day cutoff, including the ID tie-break, **before** visibility and other filters. A post rowid is a join key in one SQL statement, not a durable identifier or an ordering key. The identities join, block rules and private post settings stay in the eligibility test.
- A tag qualifies if it belongs to the signed-in reader's corresponding non-null set from `channel_settings`. This is the former equality join as a membership test. An empty set cannot match. Any mute excludes the post, even when another tag is subscribed. Any subscription adds eight once. The existing schema allows at most three tags per post.
- No vote approximation or score pruning ships. The existing rank expression still sums **every eligible candidate's** signed ballots, clips only the ranking contribution to ±6 and applies the same clock arithmetic. The inner and outer sorts both use rank, creation time and ID descending. Only 16 rows reach the ordinary field projection, including the full unclipped score, viewer-only flags, pseudonymous byline and visible-reply count. The 16th row still controls lookahead. The existing expansion queries for up to 15 posts are unchanged.
- One statement covers retrieval, filtering, scoring and base-row projection. This is not a new snapshot across separate expansion queries or HTTP requests. Unanswered may have to inspect reply histories during eligibility. Neither ballots per candidate nor replies per selected post are bounded here.

**Rejected path.** An exploratory first-pass plan selected 16 seeds by optimistic score (plus six for votes), scored those seeds, then pruned only candidates strictly behind the weakest seed's complete rank/time/ID tuple at their own ceiling. It cut the dense selective fixture from 39,808 to 1,024 ballot inputs, but repeatedly materializing the extra sets hurt sparse requests. In one 24-pair screen on the pre-integration parent `190765a`, a 600-post zero-ballot p50 went from 3.20 to 5.35 ms. This was a development screen, not the benchmark below. The simpler choice never has to prove a voter bound on an individual candidate.

## Synthetic evidence

Reference: `01be96bad378845c6be2d47c80727ac04eb97799`. Linux x64, Node 24.24.0, SQLite 3.54.1. The parent and candidate used the same in-memory database, synthetic session and fixed clock. Each of three runs alternated request order within pairs, discarded 12 warm-up pairs and timed 80 requests per arm per fixture through Hono and JSON parsing. Times below are medians of the three per-run nearest-rank p50s and p95s, not pooled percentiles. [All run summaries](../../labs/recommendation-product/first-page-runs.jsonl) include fixture sizes and the individual tails.

| Fixture    | Parent p50 / p95 ms | Candidate p50 / p95 ms | Preference flag checks |   Ballot inputs | Visible reply inputs |
| ---------- | ------------------: | ---------------------: | ---------------------: | --------------: | -------------------: |
| tiny       |       2.427 / 3.521 |          2.476 / 3.529 |                  0 → 0 |           0 → 0 |                0 → 0 |
| sparse     |       3.972 / 6.078 |          3.217 / 4.888 |                  0 → 0 |           0 → 0 |                0 → 0 |
| one        |       5.031 / 9.937 |          4.096 / 8.603 |              1,200 → 3 |   3,345 → 3,080 |             276 → 64 |
| three-tags |       4.993 / 6.445 |          4.183 / 5.180 |              1,200 → 3 |   3,395 → 3,080 |             316 → 64 |
| mixed      |       5.939 / 8.924 |          4.007 / 6.561 |             7,700 → 23 |   3,035 → 2,705 |             328 → 64 |
| many       |       7.780 / 9.995 |          3.758 / 4.651 |            21,725 → 55 |   2,970 → 2,705 |             276 → 64 |
| selective  |      8.347 / 12.008 |         8.031 / 11.551 |              1,200 → 3 | 39,808 → 39,424 |            528 → 384 |
| tied       |     19.986 / 29.388 |         8.497 / 12.125 |              1,200 → 3 | 76,800 → 39,424 |         14,400 → 384 |
| negative   |      7.786 / 12.139 |         7.319 / 10.149 |              1,200 → 3 | 39,424 → 39,424 |            384 → 384 |
| reverse    |      7.955 / 12.097 |         7.433 / 11.279 |              1,200 → 3 | 39,424 → 39,424 |            384 → 384 |

- Tiny is 50 posts, sparse is 600, both with no settings, votes or replies. With five ballots and four replies per recent post, one and three-tags use one reader setting; mixed uses 6,000 historical posts, eight settings and three tags; many uses 24 settings and one tag. The last four fixtures have 600 posts with 64 ballots and 24 replies each: saturated positive with mixed subscriptions, exact ties, all negative and older groups improving in score against the scan order. These are stress shapes, not measured user frequencies.
- Counts are **untimed** SQL expression probes with a fresh equality check. They measure evaluations of the reader's setting flags and inputs to the vote sums and visible-reply count, not page reads, all membership comparisons or complete SQLite work. The uninstrumented plan here used the covering recency index, rowid lookups, indexed tags per post, uncorrelated reader lists and one temporary order sort. Future optimizers may choose other plans; correctness does not rely on their visitation order.
- The tiny case pays a small setup cost. Its worst individual p95 change was +0.49 ms. One-setting and selective fixtures also had individual p95 increases of 0.34 and 0.31 ms respectively; this is not a universal speedup. The mixed and many-setting cases improved in all three rounds. The large tied-case difference comes from avoiding repeated projection of provisional leaders. Even there, 38,400 inputs remain for ranking and 1,024 for final raw scores.
- The original 432-way grid matched all DTOs. Of 993 prepared statements, 985 were unchanged modulo whitespace and only the eight expected authenticated first-page statements differed. Another 240 first-page comparisons cover changed visibility, both block directions, retired authors, deleted replies, age boundaries, Feed Off and analyzed SQLite statistics. All ten timed fixture pairs also compared complete response JSON and no-store behavior before timing. These observations do not estimate production throughput, device performance, concurrent writes or recommendation quality.

## Reproduce

For this historical first-page comparison, run both the application and comparison scripts from `ac5247efead39ac5db8f54ded76ebf46893169a6` (the same #111 runtime and verification blobs). The newer [continuation comparison](interests-continuation.md) checks different statements against a different parent. Use a separate **trusted** parent checkout: the harness imports its code. Install locked dependencies in both and keep the browser preview on loopback only.

```sh
git worktree add --detach ../interests-first ac5247efead39ac5db8f54ded76ebf46893169a6
cd ../interests-first
git worktree add --detach ../interests-parent 01be96bad378845c6be2d47c80727ac04eb97799
npm ci --ignore-scripts
(cd ../interests-parent && npm ci --ignore-scripts)
node --disable-warning=ExperimentalWarning labs/recommendation-product/verify-parent.ts ../interests-parent
for round in 1 2 3; do
  node --disable-warning=ExperimentalWarning labs/recommendation-product/measure-first-interests.ts ../interests-parent
done
npm test -- tests/opportunity-feed.test.ts tests/opportunity-windows.test.ts tests/interests-api.test.ts
```

Append `--plans` to the measurement command to print uninstrumented plans to stderr. The historical [deep-page investigation](interests-opportunity-preview.md#ordinary-interests-deep-page-query-cost) used its own parent and its then-current comparison script.
