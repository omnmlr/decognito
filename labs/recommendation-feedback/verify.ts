import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
  arms,
  design,
  due,
  poolAt,
  publicSlate,
  rates,
  seeds,
  simulate,
  u,
  world,
  type Item,
} from "./model.ts";
const base = arms.baseline!,
  both = arms.both!;
const sc = { supply: 12, visitors: 2, aligned: false },
  seed = seeds[0],
  w = world(seed, sc);
const item = (
  id: number,
  created: number,
  overrides: Partial<Item> = {},
): Item => ({
  id,
  created,
  topic: 0,
  question: true,
  solved: false,
  replies: 0,
  net: 0,
  ...overrides,
});
test("ordered factual arrivals, initial conditions and scoring boundary", () => {
  assert.ok(
    w.every(
      (x, i) =>
        i === x.item.id && (!i || x.item.created > w[i - 1]!.item.created),
    ),
  );
  assert.ok(
    w
      .filter((x) => x.item.created >= 0)
      .every((x) => x.item.net === 0 && x.item.replies === 0 && !x.item.solved),
  );
  assert.deepEqual(
    Object.keys(w[0]!.item).sort(),
    ["id", "created", "topic", "question", "solved", "replies", "net"].sort(),
  );
  assert.ok(
    w
      .filter(
        (x) => x.item.created >= design.starts && x.item.created < design.ends,
      )
      .every((x) => x.item.created + design.horizon < design.hours),
  );
  assert.equal(u(seed, 3, 17, 20), u(seed, 3, 17, 20));
  assert.notEqual(u(seed, 3, 17, 20), u(seed, 17, 3, 20));
});
test("window extension is bounded, disjoint, visible, unreplied and not exhaustive", () => {
  const dense = Array.from({ length: 1400 }, (_, i) => item(i, i / 96));
  const now = 1400 / 96;
  const visible = (id: number) => id % 4 !== 0;
  const a = poolAt(dense, dense.length, now, visible, false),
    b = poolAt(dense, dense.length, now, visible, true);
  assert.equal(a.inspected, 600);
  assert.equal(b.extra, 120);
  assert.ok(b.inspected <= 840);
  assert.ok(b.pool.length <= 720);
  assert.equal(new Set(b.pool.map((p) => p.id)).size, b.pool.length);
  assert.ok(b.pool.every((p) => visible(p.id)));
  assert.deepEqual(b.pool.slice(0, a.pool.length), a.pool);
  assert.ok(
    dense.filter((p) => visible(p.id) && due(p, now, 0)).length >
      b.pool.filter((p) => due(p, now, 0)).length,
  );
  const none = dense.map((p) => ({ ...p, replies: 1 }));
  assert.equal(poolAt(none, none.length, now, () => true, true).extra, 0);
  assert.throws(
    () => poolAt(dense, dense.length, 0, () => true, false),
    /Future/,
  );
});
test("one insertion after the first seven; no hidden usefulness or future action is supplied", () => {
  const d = Array.from({ length: 40 }, (_, i) => item(i, i / 4)),
    a = publicSlate(d, 10, 0, false).list,
    b = publicSlate(d, 10, 0, true);
  assert.deepEqual(b.list.slice(0, 7), a.slice(0, 7));
  assert.equal(b.list[7]?.id, 0);
  assert.equal(b.changed, 1);
  assert.equal(new Set(b.list.map((p) => p.id)).size, 15);
  for (const add of [
    { replies: 1 },
    { solved: true },
    { question: false },
    { topic: 1 },
    { created: -3 },
  ] as const) {
    const p = item(0, 0, add);
    assert.equal(due(p, 10, 0), false);
  }
  assert.ok(due(item(0, 8), 10, 0));
  assert.ok(due(item(0, -2), 10, 0));
  assert.deepEqual(publicSlate(d, 10, 7, true), publicSlate(d, 10, 7, false));
});
test("A/A reproducibility; independent potential draws and immutable starting world", () => {
  const copy = structuredClone(w);
  const first = simulate(w, seed, sc, base);
  simulate(w, seed, sc, both);
  assert.deepEqual(first, simulate(w, seed, sc, base));
  assert.deepEqual(w, copy);
  const no = simulate(w, seed, sc, both, { noResponses: true, noVotes: true });
  assert.ok(no.everShown > 0);
  assert.equal(no.firstReply, 0);
  assert.equal(no.useful, 0);
  assert.equal(no.restrictedWait, no.eligible * design.horizon);
  assert.equal(no.eligible, first.eligible);
  assert.ok(
    first.responseCount <= first.visits &&
      first.usefulCount <= first.responseCount,
  );
});
test("at sparse supply the extended window cannot change ranking or outcomes", () => {
  for (const reserve of [false, true]) {
    const a = simulate(w, seed, sc, { extend: false, reserve }),
      b = simulate(w, seed, sc, { extend: true, reserve });
    assert.deepEqual({ ...a, retrieved: 0 }, { ...b, retrieved: 0 });
  }
});
test("transfer of selected actions is bounded; useful never exceeds visible reply, and censored waits count", () => {
  for (const arm of Object.values(arms)) {
    const o = simulate(w, seed, sc, arm);
    assert.ok(o.eligible > 0);
    assert.ok(
      o.useful <= o.firstReply &&
        o.firstReply <= o.everShown &&
        o.everShown <= o.eligible,
    );
    assert.ok(o.displays >= o.everShown);
    assert.ok(o.restrictedWait >= (o.eligible - o.useful) * design.horizon);
    assert.ok(o.restrictedWait <= o.eligible * design.horizon);
    assert.ok(
      o.extraDemand >= o.recentDemand && o.eligibleDemand >= o.extraDemand,
    );
    assert.ok(o.visits === 40 * sc.visitors);
    assert.ok(
      o.retrieved <= o.visits * (design.recent + design.scan) &&
        o.scored <= o.visits * (design.recent + design.extra),
    );
    assert.equal(rates(o).firstUseful, o.useful / o.eligible);
  }
});
test("unobserved usefulness cannot steer rankings if ballot feedback is held fixed", () => {
  const low = w.map((f) => ({ ...f, grade: { ...f.grade, evidence: 0 } })),
    high = w.map((f) => ({ ...f, grade: { ...f.grade, evidence: 1 } }));
  const a = simulate(low, seed, sc, both, { noVotes: true }),
    b = simulate(high, seed, sc, both, { noVotes: true });
  for (const key of [
    "eligible",
    "everShown",
    "displays",
    "firstReply",
    "responseCount",
    "scored",
    "changes",
    "recentDemand",
    "extraDemand",
  ] as const)
    assert.equal(a[key], b[key]);
  assert.ok(b.useful >= a.useful);
});
test("full replay is the frozen reference", () => {
  const fn = fileURLToPath(new URL("./run.ts", import.meta.url));
  assert.equal(
    execFileSync(process.execPath, [fn], { encoding: "utf8" }),
    readFileSync(new URL("./reference.tsv", import.meta.url), "utf8"),
  );
});
