# Can a stateless clock rotation help returning readers?

Offline research checkpoint on `lab/interests-counterfactual`, base `a9d2b4cdfafc63ff883037a154f1b6de77733776`. Mira's [feedback lab](../recommendation-feedback/README.md) assumes one visit per person. Its slot helped in some low-supply settings, while wider retrieval seldom helped. The [comparison preview](../../docs/engineering/interests-opportunity-preview.md) can put the same unanswered question in front of the same reader on every visit.

## Comparison plan, before running

Preserve ordinary Interests and the preview's oldest eligible question at position eight as controls. Try rotating once per quarter hour among the oldest three eligible questions, leaving the first seven, eligibility and all other relative order alone. Hypothesis: reducing repeat offers on page one gives more questions a first useful reply without collecting reader history. A clock may synchronize readers and skip older questions. Compare two frequent returning readers with the same number of one-time visitors. Add an unproductive stream of extra questions to check displacement. Inspect sparse, intermediate and crowded supply separately.

Primary outcome is first useful reply within 12 hours for the same cohort of ordinary questions matching a selected topic, including those never shown. Report reach, all visible replies, repeat displays, topic variety, freshness and extra-stream exposure separately. Retain a new candidate only for further study if useful coverage consistently improves over oldest in the returning-reader cells without increasing exposure to the extra stream. No change to ordinary ranking, product gates, pagination, database or client. All histories and usefulness labels are synthetic and evaluator-only. No collection or live study.

Pending work in this directory: implement the paired simulation, verify against SQLite, freeze the replay and document failures. Strict Node 24 and root locked development dependencies. Do not enable or deploy a preview.
