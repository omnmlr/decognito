// Simulated hours. No serving module imports this experiment.
export const design = {
  hours: 40,
  starts: 8,
  ends: 24,
  horizon: 12,
  warm: 24,
  slots: 15,
  recent: 600,
  scan: 240,
  extra: 120,
} as const;
export const seeds = [17011, 27103, 37307, 47903, 58309, 69109] as const;
export type Arm = { extend: boolean; reserve: boolean };
export const arms: Readonly<Record<string, Arm>> = {
  baseline: { extend: false, reserve: false },
  slot: { extend: false, reserve: true },
  wide: { extend: true, reserve: false },
  both: { extend: true, reserve: true },
};
export type Scenario = { supply: number; visitors: number; aligned: boolean };
type Question = {
  id: number;
  created: number;
  topic: number;
  question: boolean;
  solved: boolean;
  replies: number;
  net: number;
};
export type Item = Readonly<Question>;
type Grade = { evidence: number; visible: boolean };
type Fact = { item: Item; grade: Grade };
export type Obs = {
  eligible: number;
  everShown: number;
  displays: number;
  firstReply: number;
  useful: number;
  restrictedWait: number;
  responseCount: number;
  usefulCount: number;
  visits: number;
  scored: number;
  retrieved: number;
  changes: number;
  sampleVisits: number;
  eligibleDemand: number;
  recentDemand: number;
  extraDemand: number;
};
export type Rates = ReturnType<typeof rates>;
export function rates(o: Obs) {
  const div = (n: number, d: number) => (d ? n / d : null);
  return {
    firstUseful: div(o.useful, o.eligible),
    firstReply: div(o.firstReply, o.eligible),
    everShown: div(o.everShown, o.eligible),
    displays: div(o.displays, o.eligible),
    restrictedWait: div(o.restrictedWait, o.eligible),
    extraCoverage: div(o.extraDemand, o.eligibleDemand),
    recentCoverage: div(o.recentDemand, o.eligibleDemand),
    inspectedPerVisit: div(o.retrieved, o.visits),
    scoredPerVisit: div(o.scored, o.visits),
    slotChanged: div(o.changes, o.visits),
  };
}
function mix(v: number) {
  let x = v >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}
// Counter-based draws. Same potential outcomes for a given seed, visitor and post in every arm, regardless of traversal.
export const u = (seed: number, a: number, b: number, salt: number) =>
  mix(
    mix(seed) ^
      mix(Math.imul(a + 1, 0x9e3779b1)) ^
      mix(Math.imul(b + 1, 0x27d4eb2d)) ^
      mix(salt),
  ) / 4294967296;
export function world(seed: number, s: Scenario): Fact[] {
  const out: Fact[] = [];
  for (let hour = -design.warm; hour < design.hours; hour++)
    for (let j = 0; j < s.supply; j++) {
      const id = out.length,
        q = u(seed, id, 0, 1) < 0.45,
        warm = hour < 0,
        topic = Math.floor(u(seed, id, 0, 2) ** 1.35 * 8);
      const item = {
        id,
        created: hour + (j + 0.5) / (4 * s.supply),
        topic,
        question: q,
        solved: q && warm && u(seed, id, 0, 3) < 0.18,
        replies: q && warm && u(seed, id, 0, 4) < 0.38 ? 1 : 0,
        net: warm ? Math.floor(9 * u(seed, id, 0, 5)) - 3 : 0,
      };
      out.push({
        item,
        grade: {
          evidence: u(seed, id, 0, 6),
          visible: u(seed, id, 0, 7) > 0.04,
        },
      });
    }
  return out;
}
export function poolAt(
  all: readonly Item[],
  end: number,
  now: number,
  visible: (id: number) => boolean,
  extend: boolean,
) {
  const pool: Item[] = [];
  let inspected = 0,
    extra = 0;
  for (
    let j = end - 1;
    j >= 0 && end - j <= design.recent + (extend ? design.scan : 0);
    j--
  ) {
    const p = all[j]!,
      base = end - j <= design.recent,
      age = now - p.created;
    if (age < 0) throw Error("Future post in snapshot");
    if (age > 30 * 24 || (!base && (age > 24 || extra >= design.extra))) break;
    inspected++;
    if (!visible(p.id)) continue;
    if (base || (p.question && !p.solved && !p.replies)) {
      pool.push(p);
      if (!base) extra++;
    }
  }
  return { pool, inspected, extra };
}
export const due = (p: Item, now: number, topic: number) =>
  p.topic === topic &&
  p.question &&
  !p.solved &&
  !p.replies &&
  now - p.created >= 2 &&
  now - p.created <= design.horizon;
export function publicSlate(
  pool: readonly Item[],
  now: number,
  topic: number,
  reserve: boolean,
) {
  const ordered = pool
    .map((p) => ({
      p,
      value:
        8 * Number(topic === p.topic) +
        Math.min(6, Math.max(-6, p.net)) +
        Math.max(0, 12 - (now - p.created) / 6),
    }))
    .sort(
      (a, b) =>
        b.value - a.value || b.p.created - a.p.created || b.p.id - a.p.id,
    )
    .map((x) => x.p);
  const first = ordered.slice(0, design.slots);
  if (!reserve || first.length < 8) return { list: first, changed: 0 };
  const early = new Set(first.slice(0, 7).map((p) => p.id));
  let target: Item | undefined;
  for (const p of pool)
    if (
      !early.has(p.id) &&
      due(p, now, topic) &&
      (!target ||
        p.created < target.created ||
        (p.created === target.created && p.id < target.id))
    )
      target = p;
  if (!target || target.id === first[7]!.id) return { list: first, changed: 0 };
  const rest = first.filter((p) => p.id !== target.id);
  rest.splice(7, 0, target);
  return { list: rest.slice(0, design.slots), changed: 1 };
}
const zeros = (): Obs => ({
  eligible: 0,
  everShown: 0,
  displays: 0,
  firstReply: 0,
  useful: 0,
  restrictedWait: 0,
  responseCount: 0,
  usefulCount: 0,
  visits: 0,
  scored: 0,
  retrieved: 0,
  changes: 0,
  sampleVisits: 0,
  eligibleDemand: 0,
  recentDemand: 0,
  extraDemand: 0,
});
export function simulate(
  facts: readonly Fact[],
  seed: number,
  s: Scenario,
  arm: Arm,
  opts: { noResponses?: boolean; noVotes?: boolean } = {},
): Obs {
  const all: Question[] = facts.map((f) => ({ ...f.item })),
    visible = (id: number) => facts[id]!.grade.visible;
  const stats = zeros(),
    outcomes = new Map<
      number,
      { shows: number; reply: boolean; usefulWait: number | null }
    >();
  for (const p of all)
    if (
      p.created >= design.starts &&
      p.created < design.ends &&
      visible(p.id) &&
      p.question &&
      !p.solved &&
      !p.replies
    )
      outcomes.set(p.id, { shows: 0, reply: false, usefulWait: null });
  let end = 0;
  for (let h = 0; h < design.hours; h++)
    for (let v = 0; v < s.visitors; v++) {
      const visit = h * s.visitors + v,
        now = h + 0.3 + (0.6 * (v + 0.5)) / s.visitors;
      const topic = Math.floor(8 * u(seed, visit, 0, 10));
      const skill =
        s.aligned && u(seed, visit, 0, 11) < 0.8
          ? topic
          : Math.floor(8 * u(seed, visit, 0, 12));
      while (end < all.length && all[end]!.created <= now) end++;
      const { pool, inspected } = poolAt(all, end, now, visible, arm.extend),
        { list, changed } = publicSlate(pool, now, topic, arm.reserve);
      stats.visits++;
      stats.scored += pool.length;
      stats.retrieved += inspected;
      stats.changes += changed;
      // Same-state counterfactual recall of ALL currently due public posts for this visit's subscribed topic, independent of ranking.
      if (!v && h % 4 === 0) {
        stats.sampleVisits++;
        const r = poolAt(all, end, now, visible, false).pool,
          x = poolAt(all, end, now, visible, true).pool;
        stats.recentDemand += r.filter((p) => due(p, now, topic)).length;
        stats.extraDemand += x.filter((p) => due(p, now, topic)).length;
        for (
          let j = end - 1;
          j >= 0 && now - all[j]!.created <= design.horizon;
          j--
        ) {
          const p = all[j]!;
          if (visible(p.id) && due(p, now, topic)) stats.eligibleDemand++;
        }
      }
      let answered = false;
      list.forEach((p, index) => {
        const st = outcomes.get(p.id),
          wait = now - p.created,
          inWindow = st && wait <= design.horizon;
        if (inWindow) st.shows++;
        if (u(seed, visit, p.id, 20) >= 0.82 / Math.sqrt(1 + 0.35 * index))
          return;
        const g = facts[p.id]!.grade;
        // A unique one-visit reader can cast at most one ballot on an examined item, in response to a synthetic quality variable.
        if (!opts.noVotes && u(seed, visit, p.id, 21) < 0.22)
          all[p.id]!.net +=
            u(seed, visit, p.id, 22) < 0.2 + 0.6 * g.evidence ? 1 : -1;
        if (answered || opts.noResponses || !p.question || p.solved) return;
        const effort = topic === p.topic ? 0.19 : 0.09;
        if (u(seed, visit, p.id, 23) >= effort) return;
        answered = true;
        all[p.id]!.replies++;
        stats.responseCount++;
        const useful =
          u(seed, visit, p.id, 24) <
          (skill === p.topic ? 0.48 : 0.05) + 0.23 * g.evidence;
        if (useful) stats.usefulCount++;
        if (inWindow) {
          st.reply = true;
          if (useful && st.usefulWait === null) st.usefulWait = wait;
        }
      });
    }
  stats.eligible = outcomes.size;
  for (const o of outcomes.values()) {
    stats.displays += o.shows;
    stats.everShown += Number(o.shows > 0);
    stats.firstReply += Number(o.reply);
    stats.useful += Number(o.usefulWait !== null);
    stats.restrictedWait += o.usefulWait ?? design.horizon;
  }
  return stats;
}
