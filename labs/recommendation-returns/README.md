# Can a stateless clock rotation help returning readers?

Offline research checkpoint on `lab/interests-counterfactual`, base `a9d2b4cdfafc63ff883037a154f1b6de77733776`. Mira's [feedback lab](../recommendation-feedback/README.md) assumes one visit per person. Its slot helped in some low-supply settings, while wider retrieval seldom helped. The [comparison preview](../../docs/engineering/interests-opportunity-preview.md) can put the same unanswered question in front of the same reader on every visit.

## Comparison plan, before running

Preserve ordinary Interests and the preview's oldest eligible question at position eight as controls. Try rotating once per quarter hour among the oldest three eligible questions, leaving the first seven, eligibility and all other relative order alone. Hypothesis: reducing repeat offers on page one gives more questions a first useful reply without collecting reader history. A clock may synchronize readers and skip older questions. Compare two frequent returning readers with the same number of one-time visitors. Add a stream of extra questions to check displacement. Inspect sparse, intermediate and crowded supply separately.

Primary outcome is first useful reply within 12 hours for the same cohort of ordinary questions matching a selected topic, including those never shown. Report reach, all visible replies, repeat displays, topic variety, freshness and extra-stream exposure separately. Retain a new candidate only for further study if useful coverage consistently improves over oldest in the returning-reader cells without increasing exposure to the extra stream. No change to ordinary ranking, product gates, pagination, database or client. All histories and usefulness labels are synthetic and evaluator-only. No collection or live study.

## Milestone 1, December 12

Plan `332699ad759395b8e32d3bc688a1bb9fa10fa8ce`, implementation and frozen result `8d7100811fdd948a0542374620a829f686c83387`. Run from the repository root on Node 24.22.3 with the locked development tools. Root Vitest and the existing workflow do not discover this separate lab.

```sh
node labs/recommendation-returns/run.ts
node labs/recommendation-returns/run.ts --rows
node --disable-warning=ExperimentalWarning --test labs/recommendation-returns/verify.ts
./node_modules/.bin/tsc -p labs/recommendation-returns/tsconfig.json
./node_modules/.bin/prettier --check labs/recommendation-returns
```

[model.ts](model.ts) reuses Mira's [candidate selection and SQLite-compatible arithmetic](../recommendation/ranking.ts), [arrival generator, seeds and counter-based draws](../recommendation-feedback/model.ts). [verify.ts](verify.ts) passed four tests including byte-for-byte replay of [reference.tsv](reference.tsv), unchanged order outside the one promotion, cold start, and complete page-by-page comparison with both real SQLite queries on a fixed in-memory snapshot. The snapshot includes 1,164 posts, anonymous bylines, reverse blocking and visible replies. Strict TypeScript passed. The synthetic visibility mask in the simulation itself is shared across readers. Authorization and changes between requests remain the responsibility of the [product implementation](../../server/social.ts).

### Inputs and interpretation

- [run.ts](run.ts) pairs six seeds across 2, 12 or 48 ordinary posts per hour, with and without an extra visible zero-ballot question on the selected topic every two hours. This pressure test changes supply and consumes attention. Extra questions can get replies but cannot enter the ordinary cohort. The aggregate measures displacement, without inferring malicious intent or assuming a service can identify these questions.
- Start with 24 hours of inventory, then read a fresh first page every 15 minutes for 40 hours. All 160 visits select the same popular topic and have matching skill. Contrast 160 one-time readers with two readers alternating visits. These are deliberately extreme assumptions. The inherited generator clusters ordinary arrivals in the first quarter of each hour. Fixed visits can synchronize with that pattern. The irregular timing comparison below varies the visits only. All arms share potential draws keyed by seed, reader, post and action. Votes remain fixed to isolate the slot and reply effects. Extra posts have disjoint IDs.
- Use the newest 600 within 30 days before visibility exclusions. Oldest promotes the oldest unanswered selected Question or Help aged 2–12 hours inclusive from rank eight or lower, breaking ties by ascending ID. Rotation picks index `floor(epochMilliseconds / 900000) mod min(3, eligibleCount)` from that ordered set. No candidate means the ordinary sequence. No new state is required for ranking. The lab sorts up to 593 eligible rows after ordinary scoring. An actual SQLite selector might need more visible-reply checks than oldest. No database cost improvement is claimed.
- Each reader can respond only on first display of each post, at most once per visit overall. The chance of examination at zero-based position i is `0.82 / sqrt(1 + 0.35i)`, followed by a 19% attempt probability on topic or 9% otherwise for unsolved questions. Any response removes slot eligibility. Other readers may still answer in ordinary order. A cohort answer is useful with probability `0.48 + 0.23 × fictional quality`. This label never enters ranking.
- Reach, any reply and first useful reply are fractions of all visible, initially open, ordinary selected-topic questions created in hours [8,24), observed through age 12 hours. Pool counts across seeds. Wins and losses count paired seeds by useful count against oldest. The remainder are ties. Each pair has the same denominator. Other columns cover all 160 first pages per seed. Repeat share counts displays previously offered to that reader, including offers never examined. Extra share counts displays from the added stream. Topics and age average distinct primary topics per page and hours per displayed item.

### Decision

**Reject clock rotation.** At 48 posts/hour with returning readers and no added stream, reach rose from 395 to 409 of 421 versus oldest, but first useful answers fell from 33 to 32. Five seeds tied and one lost. Ordinary also got 32. Repeats fell only from 71.31% to 70.71%. Adding the extra stream raised its display share under rotation from 4.67% for oldest to 4.97%, while useful answers fell from 29 to 28. At 12 posts/hour under added pressure rotation did better on useful answers (8 vs 6 of 105), but also exposed more extra questions. At two posts/hour the entire cohort had just 16 questions and all three methods reached every one. With no extra stream and the same visit count, 16 got useful replies from one-time readers versus two from returning readers. At 48 posts/hour with one-time readers and no added stream rotation beat oldest 89 to 84. A fixed number of visits says little about available new help.

These small, conditional differences are descriptive. No estimated human benefit, author fairness, efficient production query, abuse protection or stable cross-request pagination follows. A changing clock could itself disturb live offsets. A single common selected topic also saturates most pages, leaving little scope to learn about diversity. Keep the ordinary feed and the loopback-only comparison unchanged. Next, relax the first-display-only assumption and test sensitivity to visit timing before interpreting any capacity estimates. No private evidence, behavioral collection, persisted reader history or UI work is needed.

### Sensitivity plan after milestone 1

Before interpreting the 48 posts/hour comparison, test the returning-reader cell without added supply on 12 fresh seeds (88001–88012). Cross regular visits with four independently timed visits per hour, and one chance to examine an item with one extra chance on the second display if the first went unexamined. Keep skill, effort and usefulness draws fixed. Compare the direction of the paired useful-answer counts and exposure changes. This checks the fragility of a one-answer difference. It cannot overrule the earlier pressure-test failure.

### Milestone 2, December 12

Sensitivity plan `38d2b18`, implementation `fc17136940c18b9130ec696ed8d22b5cf51426b4`. Reproduce [sensitivity.tsv](sensitivity.tsv) with `node labs/recommendation-returns/run.ts --sensitivity`. Add `--rows` to inspect individual synthetic runs. Visits are timed by four sorted uniform draws within each hour when irregular. On the optional second display, draw examination again at that position only if the first display was missed. An examined post cannot elicit another attempt from that reader. Five tests passed, including exact reproduction of both tables and timing and one-time reader checks. Strict TypeScript passed.

| Visit times | Second chance | Ordinary | Oldest | Rotation | Rotation wins / losses vs oldest |
| ----------- | ------------- | -------: | -----: | -------: | -------------------------------: |
| Regular     | No            |       78 |     78 |       79 |                            2 / 1 |
| Regular     | Yes           |      113 |    116 |      115 |                            2 / 2 |
| Irregular   | No            |       79 |     80 |       80 |                            1 / 1 |
| Irregular   | Yes           |      110 |    115 |      114 |                            3 / 4 |

Each row follows the same 887 synthetic questions. Counts are questions receiving at least one modeled useful answer. Rotation reached more in all four settings, but its useful-answer difference versus oldest ranged from −1 to +1. Under regular visits, allowing a second examination chance changed oldest by 38. The original one-answer difference reversed sign on fresh seeds. Reader assumptions deserve more scrutiny than slot timing.

Stop this candidate here. For a future comparison, vary the mix of returning and one-time readers and their declared topics, keeping each world's distinct reader capacity explicit. Retain both controls and the extra-supply counterexample. No shipping recommendation or new data collection follows.
