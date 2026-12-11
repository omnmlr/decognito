import { performance } from "node:perf_hooks";
import {
  algorithms,
  candidates,
  DAY,
  HOUR,
  K,
  rank,
  unanswered,
  type Algorithm,
  type Post,
} from "./ranking.ts";
import {
  community,
  dcg,
  discount,
  gini,
  jaccard,
  NOW,
  perturb,
  profile,
  ratio,
  scales,
  seeds,
  themes,
  utility,
  worlds,
  type Community,
} from "./simulation.ts";

type Metrics = {
  tasteNdcg: number;
  qualityNdcg: number;
  freshNdcg: number;
  tasteRetrievalCeiling: number;
  unansweredShare: number;
  newcomerShareOfNamed: number | null;
  anonymousShare: number;
  topics: number;
  slateNamedAuthorGini: number | null;
  hourSetOverlap: number;
  noiseSetOverlap: number;
  hourOrderedOverlap: number;
  scored: number;
  rerankVisits: number;
};
type Row = {
  seed: number;
  primary: number;
  n: number;
  active: boolean;
  cold: boolean;
  method: Algorithm;
  metrics: Metrics;
};
function orderedOverlap(a: readonly Post[], b: readonly Post[]) {
  // Mean overlap of successive top prefixes; different order of the same top K can be detected.
  const u = new Set<string>(),
    v = new Set<string>();
  let sum = 0,
    compar = 0;
  for (let i = 0; i < Math.min(a.length, b.length, K); i++) {
    u.add(a[i]!.id);
    v.add(b[i]!.id);
    sum += Array.from(u).filter((id) => v.has(id)).length / (i + 1);
    compar++;
  }
  return compar ? sum / compar : 0;
}
function trial(
  n: number,
  active: boolean,
  seed: number,
  cold: boolean,
  primary: number,
  data: Community,
): Row[] {
  const { posts, incoming, labels } = data,
    { c, affinities } = profile(primary, cold);
  const visible = (p: Post) => labels.get(p.id)!.eligible;
  const pool = candidates(posts, NOW, visible),
    full = posts.filter((p) => p.created >= NOW - 30 * DAY && visible(p));
  const nextContext = { ...c, now: NOW + HOUR };
  const nextPool = candidates(
      [...posts, ...incoming],
      nextContext.now,
      visible,
    ),
    noisy = perturb(pool, seed);
  const as = worlds.map(
    (w) =>
      new Map(
        full.map((p) => [p.id, utility(p, labels.get(p.id)!, affinities, w)]),
      ),
  );
  const ideal = (list: Post[], scores: Map<string, number>) =>
    dcg(list.map((p) => scores.get(p.id)!).sort((a, b) => b - a));
  const top = as.map((g) => ideal(pool, g)),
    ceiling = ratio(top[0]!, ideal(full, as[0]!));
  const eligibleAuthors = new Set(
    pool.map((p) => labels.get(p.id)!.publicAuthor).filter((a) => a !== null),
  );
  return algorithms.map((method) => {
    const ordered = rank(method, pool, c),
      slate = ordered.slice(0, K),
      length = slate.length;
    const exposures = new Map(
      Array.from(eligibleAuthors, (author) => [author, 0]),
    );
    let newSlots = 0,
      namedSlots = 0;
    slate.forEach((p, i) => {
      const t = labels.get(p.id)!;
      if (t.publicAuthor !== null) {
        exposures.set(
          t.publicAuthor,
          (exposures.get(t.publicAuthor) ?? 0) + discount(i),
        );
        namedSlots++;
        if (t.newcomer) newSlots++;
      }
    });
    const val = as.map((g, i) =>
      ratio(dcg(slate.map((p) => g.get(p.id)!)), top[i]!),
    );
    const later = rank(method, nextPool, nextContext),
      perturbed = rank(method, noisy, c);
    return {
      seed,
      primary,
      n,
      active,
      cold,
      method,
      metrics: {
        tasteNdcg: val[0]!,
        qualityNdcg: val[1]!,
        freshNdcg: val[2]!,
        tasteRetrievalCeiling: ceiling,
        unansweredShare: ratio(slate.filter(unanswered).length, length),
        newcomerShareOfNamed: namedSlots ? newSlots / namedSlots : null,
        anonymousShare: ratio(length - namedSlots, length),
        topics: new Set(slate.map((p) => p.tags[0])).size,
        slateNamedAuthorGini: namedSlots ? gini([...exposures.values()]) : null,
        hourSetOverlap: jaccard(ordered, later),
        noiseSetOverlap: jaccard(ordered, perturbed),
        hourOrderedOverlap: orderedOverlap(ordered, later),
        scored: pool.length,
        rerankVisits:
          method === "candidateSlate"
            ? Math.min(K, pool.length) * pool.length
            : 0,
      },
    };
  });
}
const mean = (vals: number[]) =>
  vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
const round = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);
function output() {
  const args = process.argv.slice(2);
  if (args.some((a) => !["--rows", "--timing"].includes(a)) || args.length > 1)
    throw Error("Use no flags, --rows or --timing");
  if (args[0] === "--timing") {
    const ctx = profile(677, false).c,
      data = community(4800, true, 677),
      pool = candidates(
        data.posts,
        NOW,
        (p) => data.labels.get(p.id)!.eligible,
      );
    const records = [];
    // Ranking kernel only: excludes corpus construction, SQLite reads, filtering, I/O and presentation.
    for (const method of algorithms) {
      for (let i = 0; i < 20; i++) rank(method, pool, ctx);
      const ms = [];
      for (let i = 0; i < 100; i++) {
        const t = performance.now();
        rank(method, pool, ctx);
        ms.push(performance.now() - t);
      }
      ms.sort((a, b) => a - b);
      records.push({
        method,
        n: pool.length,
        medianMs: round(ms[49]!),
        p95Ms: round(ms[94]!),
      });
    }
    console.table(records);
    return;
  }
  const rows: Row[] = [];
  for (const n of scales)
    for (const active of [false, true])
      for (const seed of seeds) {
        const data = community(n, active, seed);
        for (let primary = 0; primary < themes.length; primary++)
          for (const cold of [false, true])
            rows.push(...trial(n, active, seed, cold, primary, data));
      }
  if (args[0] === "--rows") {
    for (const r of rows) console.log(JSON.stringify(r));
    return;
  }
  const metrics = Object.keys(rows[0]!.metrics) as (keyof Metrics)[];
  const avg = (items: Row[], key: keyof Metrics) =>
    mean(
      items.flatMap((r) => (r.metrics[key] === null ? [] : [r.metrics[key]!])),
    );
  const table = (headers: string[], data: unknown[][]) =>
    [headers, ...data].map((row) => row.join("\t")).join("\n");
  const lines = [
    "Synthetic ranking benchmark v1; 8 paired seeds x 3 corpus sizes x 2 vote-activity levels x 8 primary-topic profiles x 2 declaration states. K=15.",
    table(
      ["method", ...metrics],
      algorithms.map((m) => [
        m,
        ...metrics.map((k) =>
          round(
            avg(
              rows.filter((r) => r.method === m),
              k,
            ),
          ),
        ),
      ]),
    ),
    "",
    "CandidateSlate minus current Interests; mean across eight profiles and two declaration states per seed. Seed extrema are descriptive, not confidence limits.",
    table(
      [
        "posts",
        "participation",
        "tasteDelta",
        "worstSeed",
        "bestSeed",
        "positiveSeeds",
        "qualityDelta",
        "freshDelta",
        "tasteRetrievalCeiling",
      ],
      scales.flatMap((n) =>
        [false, true].map((active) => {
          const cell = rows.filter((r) => r.n === n && r.active === active);
          const diff = (k: keyof Metrics, part = cell) =>
            avg(
              part.filter((r) => r.method === "candidateSlate"),
              k,
            ) -
            avg(
              part.filter((r) => r.method === "interests"),
              k,
            );
          const diffs = seeds.map((s) =>
            diff(
              "tasteNdcg",
              cell.filter((r) => r.seed === s),
            ),
          );
          return [
            n,
            active ? "busy" : "quiet",
            round(diff("tasteNdcg")),
            round(Math.min(...diffs)),
            round(Math.max(...diffs)),
            diffs.filter((d) => d > 0).length,
            round(diff("qualityNdcg")),
            round(diff("freshNdcg")),
            round(avg(cell, "tasteRetrievalCeiling")),
          ];
        }),
      ),
    ),
    "",
    table(
      [
        "declared",
        "method",
        "tasteNdcg",
        "qualityNdcg",
        "freshNdcg",
        "unansweredShare",
        "topics",
      ],
      [false, true].flatMap((cold) =>
        (["interests", "candidateBase", "candidateSlate"] as const).map((m) => {
          const part = rows.filter((r) => r.method === m && r.cold === cold);
          return [
            cold ? "none" : "two",
            m,
            ...(
              [
                "tasteNdcg",
                "qualityNdcg",
                "freshNdcg",
                "unansweredShare",
                "topics",
              ] as const
            ).map((k) => round(avg(part, k))),
          ];
        }),
      ),
    ),
  ];
  console.log(lines.join("\n"));
}
output();
