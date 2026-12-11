// Research only. Nothing in the server or client imports this module.
export const HOUR = 3_600_000,
  DAY = 24 * HOUR,
  K = 15;
export type Post = Readonly<{
  id: string;
  created: number;
  tags: readonly string[];
  up: number;
  down: number;
  kind: "Question" | "Help" | "Discussion" | "Resource";
  solved: boolean;
  visibleReplies: number;
}>;
export const algorithms = [
  "chronological",
  "world",
  "interests",
  "redditHot2017",
  "wilson95",
  "candidateBase",
  "candidateSlate",
] as const;
export type Algorithm = (typeof algorithms)[number];
export type Context = Readonly<{ now: number; interests: ReadonlySet<string> }>;
export const recencyOrder = (a: Post, b: Post) =>
  b.created - a.created || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);
export const unanswered = (p: Post) =>
  (p.kind === "Question" || p.kind === "Help") &&
  !p.solved &&
  !p.visibleReplies;
const matches = (p: Post, c: Context) => p.tags.some((t) => c.interests.has(t));
export function candidates(
  all: readonly Post[],
  now: number,
  visible: (p: Post) => boolean,
) {
  // Mirrors the ordinary unfiltered Interests/World query; chronology is restricted to this same pool in experiments.
  return all
    .filter((p) => p.created >= now - 30 * DAY)
    .sort(recencyOrder)
    .slice(0, 600)
    .filter(visible);
}
export function wilsonLower(up: number, down: number, z = 1.959963984540054) {
  const n = up + down;
  if (!n || !up) return 0;
  const p = up / n,
    z2 = z * z;
  return (
    (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) /
    (1 + z2 / n)
  );
}
export function historicalHot(p: Post) {
  const s = p.up - p.down;
  return Number(
    (
      Math.sign(s) * Math.log10(Math.max(Math.abs(s), 1)) +
      (p.created / 1000 - 1134028003) / 45000
    ).toFixed(7),
  );
}
export function score(method: Algorithm, p: Post, c: Context) {
  const age = (c.now - p.created) / HOUR,
    n = p.up + p.down;
  if (method === "chronological") return p.created;
  if (method === "world" || method === "interests")
    return (
      // Match SQLite arithmetic order exactly: regrouping can break a score tie.
      (method === "interests" && matches(p, c) ? 8 : 0) +
      Math.min(6, Math.max(-6, p.up - p.down)) +
      Math.max(0, 12 - (c.now - p.created) / (6 * HOUR))
    );
  if (method === "redditHot2017") return historicalHot(p);
  if (method === "wilson95") return wilsonLower(p.up, p.down);
  const halfLife =
    p.kind === "Resource" ? 72 : p.kind === "Discussion" ? 24 : 36;
  // Hand-set comparison candidate; Beta(2,2) shrinkage is not evidence that votes are unbiased.
  return (
    0.36 * Number(matches(p, c)) +
    (0.31 * (p.up + 2)) / (n + 4) +
    0.25 * 2 ** (-Math.max(0, age) / halfLife) +
    0.08 * Number(unanswered(p)) * 2 ** (-Math.max(0, age) / 48)
  );
}
export function rank(method: Algorithm, pool: readonly Post[], c: Context) {
  const sorted = pool
    .map((post) => ({ post, value: score(method, post, c) }))
    .sort((a, b) => b.value - a.value || recencyOrder(a.post, b.post));
  if (method !== "candidateSlate") return sorted.map((i) => i.post);
  // Bounded first-page rerank. One under-sampled item can move up at slot 8; broad tags cannot multiply bonuses.
  // Under-sampled means few votes, not few impressions. Neither a user's history nor an author's identity is an input.
  const slate: Post[] = [],
    topics = new Map<string, number>(),
    selected = new Set<string>();
  for (let i = 0; i < Math.min(K, sorted.length); i++) {
    let best: Post | undefined,
      max = -Infinity;
    for (const { post, value } of sorted) {
      if (selected.has(post.id)) continue;
      const primary = post.tags[0] ?? "",
        seen = topics.get(primary) ?? 0;
      const s =
        value -
        0.035 * Math.min(seen, 3) +
        (i === 7 && post.up + post.down <= 2 ? 0.08 : 0);
      if (s > max || (s === max && best && recencyOrder(post, best) < 0)) {
        best = post;
        max = s;
      }
    }
    if (!best) break;
    const t = best.tags[0] ?? "";
    selected.add(best.id);
    topics.set(t, (topics.get(t) ?? 0) + 1);
    slate.push(best);
  }
  return slate.concat(
    sorted.filter((i) => !selected.has(i.post.id)).map((i) => i.post),
  );
}
