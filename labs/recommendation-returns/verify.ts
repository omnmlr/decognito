import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase, transaction } from "../../server/db.ts";
import { feed, opportunityFeed } from "../../server/social.ts";
import { design, seeds } from "../recommendation-feedback/model.ts";
import { candidates, HOUR, K, type Post } from "../recommendation/ranking.ts";
import { NOW } from "../recommendation/simulation.ts";
import { fixture, order, policies, replay, visitTimes } from "./model.ts";

const context = { now: NOW, interests: new Set(["technology"]) };
const post = (
  id: string,
  age: number,
  overrides: Partial<Post> = {},
): Post => ({
  id,
  created: NOW - age * HOUR,
  up: 0,
  down: 0,
  visibleReplies: 0,
  solved: false,
  kind: "Question",
  tags: ["technology"],
  ...overrides,
});
const ids = (posts: readonly { id: string }[]) => posts.map((p) => p.id);

test("promotion respects boundaries, tie order, the protected prefix and explicit choices", () => {
  const head = Array.from({ length: 7 }, (_, i) =>
    post("head" + i, 3, { up: 8 }),
  );
  const edges = [
    post("z", 12),
    post("a", 12, { kind: "Help", tags: ["music", "technology"] }),
    post("c", 2),
    post("too-old", 12 + 1 / HOUR),
    post("too-young", 2 - 1 / HOUR),
    post("replied", 12, { visibleReplies: 1 }),
    post("solved", 12, { solved: true }),
    post("resource", 12, { kind: "Resource" }),
    post("none", 12, { tags: ["life"] }),
  ];
  const pool = [...edges, ...head];
  const before = structuredClone(pool);
  const ordinary = order(pool, context, "ordinary");
  assert.deepEqual(
    ids(order(pool, context, "oldest").slice(0, 7)),
    ids(ordinary.slice(0, 7)),
  );
  assert.equal(order(pool, context, "oldest")[7]?.id, "a");
  for (const policy of policies) {
    const cold = { now: NOW, interests: new Set<string>() };
    assert.deepEqual(order(pool, cold, policy), order(pool, cold, "ordinary"));
    assert.deepEqual(
      order(head, context, policy),
      order(head, context, "ordinary"),
    );
    assert.deepEqual(
      order(pool.slice(3), context, policy),
      order(pool.slice(3), context, "ordinary"),
    );
  }
  // Shift the entire snapshot, leaving all ages and eligibility unchanged.
  for (let i = 0; i < 6; i++) {
    const delta = (i * HOUR) / 4;
    const shifted = pool.map((p) => ({ ...p, created: p.created + delta }));
    const result = order(shifted, { ...context, now: NOW + delta }, "rotate");
    const target = ["a", "z", "c"][i % 3]!;
    assert.equal(result[7]?.id, target);
    assert.deepEqual(
      ids(result).filter((id) => id !== target),
      ids(ordinary).filter((id) => id !== target),
    );
    assert.deepEqual(ids(result).sort(), ids(pool).sort());
  }
  assert.deepEqual(pool, before);
});

test("both controls reproduce actual SQLite order on every fixed page", () => {
  const db = openDatabase(":memory:");
  try {
    const rows = fixture(seeds[0], 48, true).filter(
      (r) => r.post.created <= NOW,
    );
    transaction(db, () => {
      const user = db.prepare(
        "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
      );
      for (const id of [
        "viewer",
        "writer",
        "blocked",
        ...Array.from({ length: 6 }, (_, i) => "voter" + i),
      ])
        user.run(id, id, NOW - 48 * HOUR);
      db.exec(
        "INSERT INTO blocks VALUES('blocked','viewer'); INSERT INTO channel_settings(identity_id,channel,subscribed) VALUES('viewer','technology',1)",
      );
      const insert = db.prepare(
        "INSERT INTO posts(id,author,title,body,type,created_at,solved,anonymous) VALUES(?,?,'Fixture','',?,?,?,?)",
      );
      const tag = db.prepare("INSERT INTO post_channels VALUES(?,?,0)");
      const vote = db.prepare(
        "INSERT INTO votes(identity_id,post,value) VALUES(?,?,?)",
      );
      const reply = db.prepare(
        "INSERT INTO replies(id,post,author,body,created_at) VALUES(?,?,'writer','fixture',?)",
      );
      for (const { post: p, grade } of rows) {
        insert.run(
          p.id,
          grade.visible ? "writer" : "blocked",
          p.kind,
          p.created,
          Number(p.solved),
          Number(p.id) % 2,
        );
        tag.run(p.id, p.tags[0]!);
        for (let i = 0; i < p.up + p.down; i++)
          vote.run("voter" + i, p.id, Math.sign(p.up - p.down));
        if (p.visibleReplies) reply.run(p.id, p.id, NOW);
      }
    });
    const visible = new Set(
      rows.filter((r) => r.grade.visible).map((r) => r.post.id),
    );
    const pool = candidates(
      rows.map((r) => r.post),
      NOW,
      (p) => visible.has(p.id),
    );
    assert.ok(pool.length > 500 && pool.length < 600 && visible.size > 600);
    const actual = (preview: boolean) => {
      const result: string[] = [];
      for (let page = 1; page <= 40; page++) {
        const res = preview
          ? opportunityFeed(db, "viewer", page, NOW)
          : feed(db, "viewer", { view: "interests", q: "", page }, NOW);
        result.push(...ids(res.posts));
        if (!res.next) break;
      }
      return result;
    };
    const regular = actual(false),
      slot = actual(true);
    assert.notEqual(regular[7], slot[7]);
    assert.deepEqual(regular, ids(order(pool, context, "ordinary")));
    assert.deepEqual(slot, ids(order(pool, context, "oldest")));
  } finally {
    db.close();
  }
});

test("one-time and returning visitors share inventory and capacity, never history in the ranker", () => {
  const scenario = { supply: 12, returning: true, extra: false };
  const base = fixture(seeds[1], 12, false);
  assert.deepEqual(
    fixture(seeds[1], 12, true).filter((r) => !r.grade.extra),
    base,
  );
  assert.deepEqual(
    Object.keys(base[0]!.post).sort(),
    Object.keys(post("fixture", 1)).sort(),
  );
  const repeat = replay(seeds[1], scenario, "rotate", { noReplies: true });
  const once = replay(seeds[1], { ...scenario, returning: false }, "rotate", {
    noReplies: true,
  });
  assert.ok(repeat.repeats > 0 && once.repeats === 0);
  assert.deepEqual({ ...repeat, repeats: 0 }, once);
  assert.equal(repeat.replies, 0);
  assert.equal(repeat.useful, 0);
  assert.ok(repeat.reached > 0);
  for (const policy of policies) {
    const run = replay(seeds[1], scenario, policy);
    assert.equal(run.eligible, repeat.eligible);
    assert.equal(run.visits, design.hours * 4);
    assert.equal(run.displays, run.visits * K);
    assert.ok(
      run.useful <= run.answered &&
        run.answered <= run.reached &&
        run.reached <= run.eligible,
    );
    assert.ok(run.answered <= run.replies && run.replies <= run.visits);
    assert.deepEqual(run, replay(seeds[1], scenario, policy));
  }
});
test("visit timing preserves capacity and only a return can confer a second chance", () => {
  const seed = 88001;
  const regular = visitTimes(seed, false);
  const varied = visitTimes(seed, true);
  assert.deepEqual(
    regular,
    Array.from({ length: 160 }, (_, i) => NOW + ((i + 0.5) * HOUR) / 4),
  );
  assert.notDeepEqual(varied, regular);
  assert.deepEqual(varied, visitTimes(seed, true));
  assert.equal(varied.length, regular.length);
  for (const [i, t] of varied.entries()) {
    assert.ok(i === 0 || varied[i - 1]! <= t);
    assert.equal(Math.floor((t - NOW) / HOUR), Math.floor(i / 4));
  }
  const scenario = { supply: 12, returning: false, extra: false };
  for (const irregular of [false, true]) {
    const first = replay(seed, scenario, "rotate", { irregular });
    assert.deepEqual(
      first,
      replay(seed, scenario, "rotate", { irregular, secondLook: true }),
    );
    const returning = { ...scenario, returning: true };
    const base = replay(seed, returning, "ordinary", { irregular });
    const retry = replay(seed, returning, "ordinary", {
      irregular,
      secondLook: true,
    });
    assert.equal(base.repeats, retry.repeats);
    assert.equal(base.reached, retry.reached);
    assert.ok(retry.replies > base.replies);
  }
});

test("both paired comparisons reproduce their frozen tables", () => {
  const path = fileURLToPath(new URL("./run.ts", import.meta.url));
  for (const [file, args] of [
    ["reference.tsv", []],
    ["sensitivity.tsv", ["--sensitivity"]],
  ] as const)
    assert.equal(
      execFileSync(process.execPath, [path, ...args], { encoding: "utf8" }),
      readFileSync(new URL(file, import.meta.url), "utf8"),
    );
});
