// All state, including the hypothetical reader history, exists in this lab only.
import { design, u, world } from "../recommendation-feedback/model.ts";
import {
  candidates,
  HOUR,
  K,
  rank,
  recencyOrder,
  unanswered,
  type Post,
  type Context,
} from "../recommendation/ranking.ts";
import { NOW, themes } from "../recommendation/simulation.ts";

export const policies = ["ordinary", "oldest", "rotate"] as const;
type Policy = (typeof policies)[number];
export type Scenario = { supply: number; returning: boolean; extra: boolean };
const topic = themes[0]!;
const interests = new Set([topic]);

// The input is the visible pool. Ranking sees no reader, usefulness or history.
export function order(pool: readonly Post[], context: Context, policy: Policy) {
  const ranked = rank("interests", pool, context);
  if (policy === "ordinary") return ranked;
  const eligible = ranked
    .slice(7)
    .filter(
      (p) =>
        unanswered(p) &&
        p.tags.some((t) => context.interests.has(t)) &&
        context.now - p.created >= 2 * HOUR &&
        context.now - p.created <= 12 * HOUR,
    )
    .sort((a, b) => recencyOrder(b, a));
  if (!eligible.length) return ranked;
  const index =
    policy === "oldest"
      ? 0
      : Math.floor(context.now / (HOUR / 4)) % Math.min(3, eligible.length);
  const target = eligible[index]!;
  ranked.splice(ranked.indexOf(target), 1);
  ranked.splice(7, 0, target);
  return ranked;
}

export function fixture(seed: number, supply: number, extra: boolean) {
  const rows = world(seed, { supply, visitors: 4, aligned: true }).map(
    ({ item: p, grade }) => ({
      post: {
        id: String(p.id).padStart(6, "0"),
        created: NOW + Math.round(p.created * HOUR),
        kind: p.question ? ("Question" as const) : ("Discussion" as const),
        tags: [themes[p.topic]!],
        up: Math.max(0, p.net),
        down: Math.max(0, -p.net),
        solved: p.solved,
        visibleReplies: p.replies,
      },
      grade: { ...grade, extra: false },
    }),
  );
  // Use disjoint IDs so adding load cannot change potential draws for ordinary posts.
  if (extra)
    for (let h = -design.warm; h < design.hours; h += 2)
      rows.push({
        post: {
          id: String(100000 + h + design.warm),
          created: NOW + h * HOUR + HOUR / 4,
          kind: "Question",
          tags: [topic],
          up: 0,
          down: 0,
          solved: false,
          visibleReplies: 0,
        },
        grade: { visible: true, evidence: 0, extra: true },
      });
  return rows;
}

export type Sensitivity = { irregular: boolean; secondLook: boolean };

export function visitTimes(seed: number, irregular: boolean) {
  return Array.from({ length: design.hours * 4 }, (_, visit) => {
    const withinHour = irregular
      ? u(seed, visit, 0, 40)
      : ((visit % 4) + 0.5) / 4;
    return NOW + Math.floor(visit / 4) * HOUR + Math.floor(withinHour * HOUR);
  }).sort((a, b) => a - b);
}

export function replay(
  seed: number,
  scenario: Scenario,
  policy: Policy,
  options: Partial<Sensitivity> & { noReplies?: boolean } = {},
) {
  const rows = fixture(seed, scenario.supply, scenario.extra);
  const grades = new Map(rows.map((r) => [r.post.id, r.grade]));
  const posts = rows.map((r) => r.post).sort((a, b) => recencyOrder(b, a));
  const postsById = new Map(posts.map((p) => [p.id, p]));
  const cohort = new Map<
    string,
    { shown: boolean; answered: boolean; useful: boolean }
  >();
  for (const p of posts) {
    const grade = grades.get(p.id)!;
    const created = (p.created - NOW) / HOUR;
    if (
      created >= design.starts &&
      created < design.ends &&
      grade.visible &&
      !grade.extra &&
      p.tags[0] === topic &&
      unanswered(p)
    )
      cohort.set(p.id, { shown: false, answered: false, useful: false });
  }
  const stats = {
    eligible: cohort.size,
    reached: 0,
    answered: 0,
    useful: 0,
    visits: 0,
    displays: 0,
    repeats: 0,
    extra: 0,
    topics: 0,
    ageHours: 0,
    replies: 0,
  };
  // A true entry permits one more examination draw after a missed first look.
  const history = new Map<number, Map<string, boolean>>();
  let end = 0;
  for (const [visit, now] of visitTimes(
    seed,
    options.irregular ?? false,
  ).entries()) {
    const reader = scenario.returning ? visit % 2 : visit;
    const seen = history.get(reader) ?? new Map<string, boolean>();
    history.set(reader, seen);
    while (end < posts.length && posts[end]!.created <= now) end++;
    const pool = candidates(
      posts.slice(Math.max(0, end - design.recent), end),
      now,
      (p) => grades.get(p.id)!.visible,
    );
    const page = order(pool, { now, interests }, policy).slice(0, K);
    stats.visits++;
    stats.topics += new Set(page.map((p) => p.tags[0])).size;
    let answered = false;
    for (const [i, p] of page.entries()) {
      const grade = grades.get(p.id)!;
      const age = (now - p.created) / HOUR;
      const outcome = age <= design.horizon ? cohort.get(p.id) : undefined;
      if (outcome) outcome.shown = true;
      stats.displays++;
      stats.ageHours += age;
      stats.extra += Number(grade.extra);
      const repeat = seen.has(p.id);
      if (repeat) {
        stats.repeats++;
        if (!seen.get(p.id)) continue;
      }
      const id = Number(p.id);
      const examined =
        u(seed, reader, id, repeat ? 30 : 20) < 0.82 / Math.sqrt(1 + 0.35 * i);
      seen.set(p.id, Boolean(options.secondLook) && !repeat && !examined);
      if (
        !examined ||
        options.noReplies ||
        answered ||
        p.kind !== "Question" ||
        p.solved
      )
        continue;
      if (u(seed, reader, id, 23) >= (p.tags[0] === topic ? 0.19 : 0.09))
        continue;
      answered = true;
      stats.replies++;
      // Visible replies feed back into eligibility, even if unhelpful.
      const original = postsById.get(p.id)!;
      original.visibleReplies++;
      if (outcome) {
        outcome.answered = true;
        if (u(seed, reader, id, 24) < 0.48 + 0.23 * grade.evidence)
          outcome.useful = true;
      }
    }
  }
  for (const o of cohort.values()) {
    stats.reached += Number(o.shown);
    stats.answered += Number(o.answered);
    stats.useful += Number(o.useful);
  }
  return stats;
}
