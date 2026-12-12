// All times in milliseconds. Generated visits have a fresh deliberate prepare+join,
// never two active tickets per person. An offer immediately ends both visits.
export const lifetime = 120_000;
export const exclusionWindow = 3_600_000;
export const regimes = {
  quiet: 1800,
  steady: 360,
  burst: 60,
  concentrated: 60,
};
export const policies = ["fifo", "shared-overlap", "one-bypass"] as const;
export type Policy = (typeof policies)[number];
export type Visit = {
  id: number;
  mode: "shared" | "anywhere";
  topics: readonly string[];
  at: number;
  stop: number;
  avoid: boolean;
};
export type World = { visits: Visit[]; blocks: Set<string> };
export const key = (a: number, b: number) =>
  a < b ? a + ":" + b : b + ":" + a;

const common = ["art", "music", "life"];
const rare = [
  "gaming",
  "food",
  "movies",
  "design",
  "health",
  "money",
  "science",
  "sports",
];
const singleton = (v: Visit) => v.mode === "shared" && v.topics.length === 1;
export const rareOnly = (v: Visit) =>
  singleton(v) && rare.includes(v.topics[0]!);

export function generate(seed: number, regime: keyof typeof regimes): World {
  // Deterministic fixture draws, never used for security or by the selector.
  const draw = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const visits: Visit[] = [];
  const blocks = new Set<string>();
  const width = regimes[regime] * 1000;
  for (let id = 0; id < 120; id++) {
    for (let j = 0; j < id; j++) if (draw(100) === 0) blocks.add(key(id, j));
    const group = id % 10,
      c = draw(common.length);
    const main = common[c]!,
      niche = rare[draw(rare.length)]!;
    const topics = [
      [niche],
      [niche],
      [main],
      [main],
      [main, niche],
      [main, niche],
      [main, niche],
      [main, common[(c + 1) % common.length]!],
      [],
      [main],
    ][group]!;
    // Forty frequent accounts revisit every wave. Eighty others visit once.
    for (let wave = 0; wave < 8; wave++) {
      if (id >= 40 && Math.floor((id - 40) / 10) !== wave) continue;
      const at = wave * (width + lifetime) + draw(width);
      const wait = draw(4) === 0 ? (10 + draw(60)) * 1000 : lifetime;
      const avoid = draw(5) === 0;
      // Stress many volunteers choosing just the same popular topic.
      const narrow = regime === "concentrated" && group >= 4 && group < 6;
      visits.push({
        id,
        at,
        stop: at + wait,
        avoid,
        mode: group < 8 ? "shared" : "anywhere",
        topics: narrow ? ["art"] : topics,
      });
    }
  }
  return { visits: visits.sort((a, b) => a.at - b.at), blocks };
}

export type Outcome = {
  visit: Visit;
  peer?: Visit;
  wait: number;
  inspected: number;
  repeat: boolean;
};

export function replay(world: World, policy: Policy, exclusions: boolean) {
  const results: Outcome[] = [];
  const avoided = new Map<string, number>();
  const seen = new Set<string>(); // Evaluator only. Never read to choose a peer.
  let queue: Outcome[] = [];
  const passed = new WeakSet<Outcome>();
  for (const v of world.visits) {
    queue = queue.filter((q) => q.visit.stop > v.at);
    for (const [pair, until] of avoided)
      if (until <= v.at) avoided.delete(pair);
    const entry: Outcome = {
      visit: v,
      wait: v.stop - v.at,
      inspected: 0,
      repeat: false,
    };
    results.push(entry);
    let best: Outcome | undefined;
    let score = -1;
    for (const q of queue) {
      entry.inspected++;
      const w = q.visit;
      const pair = key(v.id, w.id);
      if (world.blocks.has(pair) || avoided.has(pair)) continue;
      const commonCount = v.topics.filter((t) => w.topics.includes(t)).length;
      if (commonCount === 0 && (v.mode === "shared" || w.mode === "shared"))
        continue;
      if (policy === "one-bypass" && best) {
        if (singleton(w)) {
          passed.add(best);
          best = q;
        }
        break;
      }
      if (commonCount > score) {
        score = commonCount;
        best = q;
      }
      if (
        policy === "fifo" ||
        (policy === "one-bypass" && (singleton(w) || passed.has(q)))
      )
        break;
    }
    if (!best) {
      queue.push(entry);
      continue;
    }
    queue.splice(queue.indexOf(best), 1);
    const w = best.visit;
    const pair = key(v.id, w.id);
    entry.peer = w;
    best.peer = v;
    entry.wait = 0;
    best.wait = v.at - w.at;
    entry.repeat = best.repeat = seen.has(pair);
    seen.add(pair);
    if (exclusions && (v.avoid || w.avoid))
      avoided.set(pair, v.at + exclusionWindow);
  }
  return results;
}
