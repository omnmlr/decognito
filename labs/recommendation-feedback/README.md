# One opportunity slot: does anyone actually answer?

This is a separate, synthetic follow-on to the static feed comparison. **Keep production unchanged.** Getting a question onto a page and getting its first useful answer are different outcomes. In the busiest modeled communities, a broader retrieval window made substantially more open questions eligible yet had little effect on the number that received useful answers.

## Reproduce

From the repo root with Node 24, no network or packages:

```sh
node labs/recommendation-feedback/run.ts
node --test labs/recommendation-feedback/verify.ts
node labs/recommendation-feedback/run.ts --rows
```

The first command reconstructs [the small aggregate table](reference.tsv); the test compares the complete output byte for byte. The rows switch also emits fictional counts, paired seed and full scenario, in JSON Lines format. With the repo's locked development tooling installed, strict type-check with `./node_modules/.bin/tsc -p labs/recommendation-feedback/tsconfig.json`. The root Vitest config does not include this lab. No app endpoint, tracking, user experiment or deployment is part of this work.

## Preregistered comparison

The six seeds (17011, 27103, 37307, 47903, 58309, 69109), factor grid, four arms, eligibility window and primary outcome were fixed before running comparisons. Constants are hand-set, not fitted or calibrated. Each world has eight fictional topics and a one-channel declared interest per visitor. Cross 12 or 96 new posts/hour, 2 or 6 one-time visitors/hour, and aligned or independent skills. In the aligned model 80% copy their declared interest, the rest independently pick one of eight skills; actual match probability is 82.5%, vs 12.5% for independent skills. Generate 24 hours of warm-start inventory and 40 subsequent hours of visits. Use the **same arrivals and potential actions for every policy in a cell**, with a fresh mutable public state per arm. Repeated conditions sharing seeds or duplicated incident cohorts across skill/capacity scenarios are not new independent populations.

| Arm      | Candidate retrieval and first page                                                                                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline | Ordinary [Interests scoring](../../server/social.ts): newest 600 public-time records across a 30-day window, then permission/mute mask. Descending clamped net [-6,6] plus continuous recency `max(0,12−ageHours/6)` plus 8 for a subscribed-channel match; ties by time then stable ID. |
| Slot     | Same retrieval and score. Keep first seven; at slot eight insert the oldest remaining visible unanswered subscribed Question/Help aged 2–12 hours, if one exists. The tail shifts, with no duplicate post. Otherwise leave the page unchanged.                                           |
| Wide     | Same baseline ranking, but inspect at most the **next 240** records beyond the newest 600 and add at most 120 visible, unresolved, unreplied Question/Help items not older than 24 hours. Records and counts are not shared with other viewers.                                          |
| Both     | Slot plus wide retrieval. At most 840 records inspected and 720 scored per visit. The capped extension is not exhaustive retrieval.                                                                                                                                                      |

The coarse visibility mask is fixed per item, shared by all synthetic readers. It is a stand-in, not a test of actual block, mute or authorization logic. Both methods use only public content attributes, aggregate ballots, visible reply count and an explicit interest. A useful reply is an **evaluator-only label**. No ranking input includes hidden usefulness, reader skill or the identity behind an anonymous contribution. There is no access to real visits, posts or private messages. In any future implementation, real permissions and viewer-visible reply counts would have to be enforced separately.

## What closes the loop

A page offer is 15 displays, not 15 examinations. An item's potential examination uses a predetermined reader/item draw with probability `0.82 / sqrt(1 + 0.35 × zeroBasedPosition)`. Examined items can receive a ballot (22%); the probability it is positive depends on synthetic item quality, and public net votes can change later ranking. Each visitor can leave **at most one** reply to an examined and unsolved Question/Help, with 19% attempt probability for their declared topic and 9% otherwise. If replying, model usefulness as a function of skill-topic fit and synthetic quality. Counter-based draws are keyed by seed, visitor, item and action, never the order in which an arm calls a random generator. Capacity and display position may legitimately change which potential action is realized.

Any visible reply removes the question from the unanswered slot, whether helpful or not. Further ordinary exposure may still produce a first useful reply. Useful does not automatically set solved. Cohort outcomes include every eligible new, initially unsolved/unanswered question created in hours [8,24), including questions never shown. Count shows, first visible reply, first synthetic useful reply and time from creation up to exactly 12 hours. All cohorts are followed through their full horizon. A question with no useful reply contributes 12h to restricted mean wait, not zero and not an omitted observation.

## Interpreting the evidence

Across eight equally weighted scenarios, first-useful coverage was **4.196% baseline, 5.141% slot alone, 4.205% wider retrieval alone, 5.154% both**. A visible reply was more common (11.47% under baseline, 13.43% under both), and over 63% were shown to at least one reader. Exposure, response and usefulness cannot substitute for one another.

The crowded, two-visitors/hour, independent-skill cell is the counterexample: on the same baseline trace the extension covered 68.49% rather than 43.72% of currently eligible subscribed unanswered items aged 2–12h. Yet combining both interventions only added **0.025 percentage points** of first-useful coverage over baseline; five of six paired seeds did not improve. At 96 posts/hour and six visitors/hour the combined policy even increased restricted wait in both skill settings despite small gains in first-useful coverage. In the lower-supply six-visitor scenarios, the combined arm instead gained 2.24 to 2.76 percentage points and every seed improved. See the per-cell counts, paired ranges and positive-seed counts before using aggregate averages.

Candidate coverage is measured on paired snapshots **of the same baseline state** (first visit every fourth hour), pooling covered and eligible inventory over seeds. Each arm's subsequent questions, replies and ballots are endogenous; comparisons of final outcomes are total policy effects, not pure effects of retrieval. Inspected/scored counts are work-count bounds for already time-ordered synthetic data, not SQL query plans or end-to-end latency. Answer grade, reader effort, interest/skill alignment, arrivals, visibility and exposure-response curves are assumed; no real-user behavior, satisfaction, causal effect in a live community, abuse resistance or effect on people matching is established. Only synthetic cases are included. The experiment motivates a better capacity estimate before adopting either policy.
