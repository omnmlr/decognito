import { DAY, HOUR, K, type Context, type Post } from "./ranking.ts";
export const NOW = Date.UTC(2026, 0, 1);
export const seeds = [11, 37, 59, 101, 193, 311, 421, 677] as const;
export const scales = [160, 1100, 4800] as const;
export type Truth = {
  quality: number;
  publicAuthor: string | null;
  newcomer: boolean;
  eligible: boolean;
  tasteNoise: number;
};
export type Community = {
  posts: Post[];
  incoming: Post[];
  labels: Map<string, Truth>;
};
export const themes = [
  "technology",
  "science",
  "life",
  "design",
  "music",
  "education",
  "sports",
  "literature",
];
function rand(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function mix(v: number) {
  let x = v >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}
export function community(n: number, active: boolean, seed: number): Community {
  const posts: Post[] = [],
    incoming: Post[] = [],
    labels = new Map<string, Truth>();
  const authors = Math.max(12, Math.floor(Math.sqrt(n) * 2)),
    established = Math.max(1, Math.floor(authors * 0.7));
  const next = Math.max(1, Math.round(n / (35 * 24)));
  for (let i = 0; i < n + next; i++) {
    const id = i.toString(16).padStart(8, "0"),
      fixture = rand(mix(seed ^ mix(i + 1)));
    // Separate streams so changing the number of votes never changes the label or public post attributes.
    const votes = rand(mix(seed ^ mix(i + 1) ^ 0x9511219)),
      label = rand(mix(seed ^ mix(i + 1) ^ 0x729cb24));
    const age = i < n ? Math.round(fixture() * 35 * 24 * 12) / 12 : -fixture();
    const quality = (label() + label()) / 2,
      tasteNoise = label();
    const authorNumber = Math.floor(
      fixture() ** 2 * (age <= 7 * 24 ? authors : established),
    );
    const publicAuthor = fixture() < 0.17 ? null : "a" + authorNumber;
    const primary = Math.min(
        themes.length - 1,
        Math.floor(fixture() ** 1.4 * themes.length),
      ),
      tags = [themes[primary]!];
    const secondary = themes[Math.floor(fixture() * themes.length)]!;
    if (fixture() < 0.22 && secondary !== tags[0]) tags.push(secondary);
    const kind = (["Question", "Help", "Discussion", "Resource"] as const)[
      Math.floor(fixture() * 4)
    ]!;
    const solved = (kind === "Question" || kind === "Help") && fixture() < 0.2;
    const opportunity = Math.min(1, Math.max(0, age) / 72);
    const visibleReplies =
      fixture() < 0.45 * opportunity ? 1 + Math.floor(fixture() * 4) : 0;
    const eligible = fixture() > 0.065;
    const attention =
      (0.15 + 1.75 * votes() ** 2) *
      (0.15 + 0.85 * opportunity) *
      (authorNumber < 3 ? 1.6 : 1);
    const ballots = Math.floor((active ? 38 : 3) * attention);
    let up = 0;
    for (let j = 0; j < ballots; j++) if (votes() < 0.15 + 0.7 * quality) up++;
    const post: Post = {
      id,
      created: NOW - Math.round(age * HOUR),
      tags,
      up,
      down: ballots - up,
      kind,
      solved,
      visibleReplies,
    };
    (i < n ? posts : incoming).push(post);
    labels.set(id, {
      quality,
      publicAuthor,
      newcomer: publicAuthor !== null && authorNumber >= established,
      eligible,
      tasteNoise,
    });
  }
  return { posts, incoming, labels };
}
export function profile(primary: number, cold: boolean) {
  const a = primary % themes.length,
    b = (a + 3) % themes.length,
    undisclosed = (a + 1) % themes.length;
  const declared = new Set(cold ? [] : [themes[a]!, themes[b]!]);
  const c: Context = { now: NOW, interests: declared };
  const affinities = new Map([
    [themes[a]!, 1],
    [themes[b]!, 0.65],
    [themes[undisclosed]!, 0.9],
  ]);
  return { c, affinities };
}
export const worlds = ["taste", "quality", "fresh"] as const;
export type World = (typeof worlds)[number];
export function utility(
  p: Post,
  truth: Truth,
  affinities: ReadonlyMap<string, number>,
  world: World,
) {
  const taste = Math.max(0, ...p.tags.map((t) => affinities.get(t) ?? 0));
  const fresh = 1 / (1 + Math.max(0, (NOW - p.created) / HOUR) / 48);
  const weights =
    world === "taste"
      ? [0.55, 0.3, 0.1]
      : world === "quality"
        ? [0.1, 0.75, 0.1]
        : [0.1, 0.15, 0.7];
  return (
    weights[0]! * taste +
    weights[1]! * truth.quality +
    weights[2]! * fresh +
    0.05 * truth.tasteNoise
  );
}
export const discount = (position: number) => 1 / Math.log2(2 + position);
export const dcg = (values: readonly number[]) =>
  values.slice(0, K).reduce((sum, value, i) => sum + discount(i) * value, 0);
export const ratio = (a: number, b: number) => (b ? a / b : 0);
export function gini(values: number[]) {
  const x = [...values].sort((a, b) => a - b),
    n = x.length,
    sum = x.reduce((s, v) => s + v, 0);
  return sum
    ? x.reduce((s, v, i) => s + (2 * i + 1 - n) * v, 0) / (n * sum)
    : 0;
}
export function jaccard(a: readonly Post[], b: readonly Post[]) {
  const first = new Set(a.slice(0, K).map((p) => p.id)),
    second = new Set(b.slice(0, K).map((p) => p.id));
  const both = [...first].filter((id) => second.has(id)).length;
  return first.size + second.size
    ? both / (first.size + second.size - both)
    : 1;
}
export function perturb(pool: readonly Post[], seed: number) {
  return pool.map((p) => {
    const v = mix(Number.parseInt(p.id, 16) ^ mix(seed + 917));
    if (v % 20 !== 0) return p;
    return (v >>> 16) % 2 ? { ...p, up: p.up + 3 } : { ...p, down: p.down + 3 };
  });
}
