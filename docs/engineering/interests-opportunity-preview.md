# Interests: local opportunity-slot comparison

The ordinary Interests feed stays unchanged. The synthetic [feedback experiment](../../labs/recommendation-feedback/README.md) suggested showing some older, still-unanswered questions might help when readers with relevant interests are available. It did not establish that a different feed makes people better off. This alternative runs through the actual authenticated application and SQLite projections for **local comparison only**. No UI is changed and no visits, exposures, identifiers or outcomes are collected by the feature.

## Contract for Luca and independent verification

On a synthetic local instance only, opt in by setting `DECOGNITO_RANKING_PREVIEW=1` at startup. The configured application origin must also be loopback. The launcher refuses a non-loopback listener for a local origin. Under that configuration, issue an ordinary signed-in `GET /api/v1/preview/interests/opportunity?page=1`. Omitting the page means 1. No request-supplied viewer, topics, sort/filter or signal is accepted. A caller's declared channels come from their existing `/api/v1/me/interests` settings. Nothing is written by a successful read.

| Result | Meaning                                                                                                                                                                                                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | Same `{posts,next}` and per-viewer public post shape as `GET /api/v1/posts?view=interests`, including normal anonymous bylines and caller-specific fields. No rank, reason, raw score components, private interests or actor keys are added. |
| 404    | Preview disabled or configured application origin not loopback.                                                                                                                                                                              |
| 401    | No valid, current session.                                                                                                                                                                                                                   |
| 403    | Current viewer has turned Feed off.                                                                                                                                                                                                          |
| 400    | Invalid page (must be an integer 1–50) or unknown query key.                                                                                                                                                                                 |

The ordinary read limiter and `Cache-Control: no-store` still apply. The API has no anonymous or cross-account preview, no endpoint discovery/status change and no production activation path. Do not show a new control or silently use this feed as fallback. If a future opt-in UI is approved, refetch on session, subscription, block or Feed changes rather than reusing results from a previous viewer.

## Selection and consistency

1. Start with exactly the same 30-day, globally newest 600 posts as ordinary Interests. Apply the same author/deletion, two-way block, muted-channel and muted-discussion rules before scoring; no backfill from outside the window.
2. Order using the unchanged Interests expression and ties. Never disturb the first seven. From baseline position eight onwards choose the oldest visible, unsolved Question or Help in at least one explicitly subscribed channel, aged 2–12 hours inclusive with no viewer-visible reply. Ties here use ascending post ID. Promote it to position eight; shift the intervening posts, keeping everything else in order. If there is no candidate, the order is identical. A question already in the first seven is not moved.
3. Reorder once across the **whole list**, then return 15 plus a lookahead. The authorization check, ranking and DTO hydration share one read snapshot. Pagination has no duplicates or omission **if state and time remain fixed**. Separate HTTP requests use live offset pagination: changes in time, votes, subscriptions, blocks, deletes or new posts may move items across pages. No cursor, stored viewer snapshot, delivery guarantee or cross-request stability claim is introduced.

## Cost and evidence

A synthetic run on Node 24.24.0 made 40 alternating, warm, in-process Hono/SQLite requests per arm after eight warmup pairs, including JSON decoding. Values are milliseconds, not handset or deployed service capacity.

| History / votes on each of the newest 600 | Ordinary p50 / p95 | Alternative p50 / p95 |
| ----------------------------------------- | ------------------ | --------------------- |
| 600 / 0                                   | 1.81 / 2.16        | 3.08 / 3.53           |
| 6,000 / 0                                 | 1.74 / 1.98        | 2.87 / 3.15           |
| 6,000 / 12                                | 2.72 / 6.89        | 3.95 / 7.98           |

SQLite used the covering recency index and primary-key post lookups in all three fixtures. The alternative materializes at most 600 candidates then hydrates at most 16 parent rows and expands at most 15. It added two temporary sort sites compared with the ordinary query. Materializing vote/interest inputs once per eligible post removed a redundant vote-aggregate site from the initial candidate query. These are **not** fixed work bounds on engagement within a post: ballots, visible replies, reactions and poll rows can grow. The count of plan sites is not the number of runtime iterations. The benchmark is read-only after setup; it is not a live load test.

To reproduce on trusted local source:

```sh
npm test -- tests/opportunity-feed.test.ts
node labs/recommendation-product/measure.ts --plans
# From this candidate, supply a separate local checkout of its verified parent:
node labs/recommendation-product/verify-parent.ts /path/to/parent-checkout
```

Against parent `84dc08a`, 432 comparisons across 780 synthetic posts, three viewers (including a guest), four views and multiple filters/sorts/pages produced identical ordinary DTOs and 993 identical SQL statements ignoring whitespace. Sign-in, Feed Off, interest replacement, both block directions, item/channel mutes, anonymization, retirement, visible vs deleted/blocked replies and the global window are covered by the product-route tests.

**Decision:** keep default-off. Do not widen retrieval to chase exposure. A production recommendation requires independent review, cost evidence under representative hardware and highly engaged posts, a decision about cross-request pagination, and credible evidence of benefit to readers/questions, not impressions. No behavioral study or telemetry is authorized by this preview.

## Ordinary Interests: deep-page query cost

These are historical measurements for the deep-page change. The [current continuation comparison](interests-continuation.md) applies the page-one plan to later pages. For the current first-page plan, parent and reproduction commands, see [the separate first-page results](interests-first-page.md). Use the comparison script from the corresponding historical checkout when reproducing the earlier results below.

Ordinary signed-in Interests still uses the same ranking, filters, 600-post candidate pool, tie order, 15-post page and one-post lookahead. Starting on page two, it selects the page's post IDs and ranking values in one SQLite statement before hydrating full post fields. That keeps the reply-count projection and second ballot aggregation out of rows skipped by OFFSET. Selection predicates (including an explicit Unanswered filter) can still require their own reply lookups. The change introduces no cache, schema migration, recommendation signal or collection. It does not stabilize pages across independent requests. Page one, guests, text search, author/channel filters, explicit sorts, other feeds and the preview keep their prior queries.

**Synthetic cost check (Node 24.24, fixed clock, in-memory app).** Against parent `da8769d`, 432 exact DTO comparisons matched; 969 prepared statements were unchanged and 24 used the optimized page SQL. With 600 posts each holding 64 ballots and 24 replies, page 39 went from 76,544 to 39,424 inputs to vote sums and from 14,304 to 384 inputs to visible-reply counts. Uninstrumented HTTP request p50/p95 was 7.23/8.33 ms before and 3.63/5.46 ms after in one alternating 24-sample run. Page 10 p50 went from 4.38 to 3.29 ms. The sparse page-two p50 was 1.23 vs 1.28 ms; this is not a promise of a speedup for each request. On page one SQL and input counts were unchanged. These are two measured projections, not bounds on all ballot or reply work; no handset or deployment capacity is inferred.

To repeat: run `node labs/recommendation-product/measure-deep-interests.ts /path/to/trusted-parent` after installing locked dependencies in both checkouts; run the adjacent `verify-parent.ts` against the same parent for exact DTO comparison.
