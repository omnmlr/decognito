import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDatabase, transaction } from "../../server/db.ts";
import { feed } from "../../server/social.ts";
import {
  algorithms,
  candidates,
  DAY,
  HOUR,
  historicalHot,
  K,
  rank,
  score,
  unanswered,
  wilsonLower,
  type Post,
} from "./ranking.ts";
import {
  community,
  dcg,
  gini,
  jaccard,
  NOW,
  profile,
  scales,
  seeds,
  themes,
  worlds,
  utility,
} from "./simulation.ts";
const ctx = profile(0, false).c;
function post(id: string, extra: Partial<Post> = {}): Post {
  return {
    id,
    created: NOW,
    up: 0,
    down: 0,
    tags: ["technology"],
    kind: "Question",
    solved: false,
    visibleReplies: 0,
    ...extra,
  };
}
test("known formula values and boundaries", () => {
  assert.equal(
    score("world", post("a", { created: NOW - 3 * HOUR, up: 14 }), ctx),
    17.5,
  );
  assert.equal(
    score("world", post("a", { created: NOW - 100 * HOUR, down: 14 }), ctx),
    -6,
  );
  assert.equal(
    score(
      "interests",
      post("a", { tags: ["life", "technology", "design"] }),
      ctx,
    ),
    20,
  );
  assert.equal(
    score("interests", post("a", { tags: ["music", "life"] }), ctx),
    12,
  );
  assert.equal(wilsonLower(0, 0), 0);
  assert.equal(wilsonLower(0, 5), 0);
  assert.ok(Math.abs(wilsonLower(1, 0) - 0.20654931437723745) < 1e-12);
  assert.ok(wilsonLower(9, 1) > wilsonLower(1, 0));
  assert.ok(wilsonLower(90, 10) > wilsonLower(9, 1));
  const epoch = 1134028003 * 1000;
  for (const [net, expected] of [
    [-10, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [10, 1],
    [100, 2],
  ] as const) {
    assert.equal(
      historicalHot(
        post("a", {
          created: epoch,
          up: Math.max(net, 0),
          down: Math.max(-net, 0),
        }),
      ),
      expected,
    );
  }
  assert.equal(
    historicalHot(post("a", { created: epoch + 12.5 * HOUR, up: 1 })),
    1,
  );
  assert.equal(unanswered(post("a")), true);
  for (const f of [
    { visibleReplies: 1 },
    { solved: true },
    { kind: "Resource" },
  ] as const)
    assert.equal(unanswered(post("a", f)), false);
});
test("inclusive cutoff, global 600 before per-view eligibility, and fixed-page order", () => {
  const docs = Array.from({ length: 605 }, (_, i) =>
    post(String(i).padStart(3, "0")),
  );
  const pick = candidates(docs, NOW, (p) => p.id < "590");
  assert.equal(pick.length, 585);
  assert.equal(pick.at(-1)?.id, "005");
  assert.equal(pick[0]?.id, "589");
  assert.deepEqual(
    candidates(
      [
        post("ok", { created: NOW - 30 * DAY }),
        post("no", { created: NOW - 30 * DAY - 1 }),
      ],
      NOW,
      () => true,
    ).map((p) => p.id),
    ["ok"],
  );
  for (const method of algorithms) {
    const a = rank(method, pick, ctx),
      b = rank(method, [...pick].reverse(), ctx);
    assert.deepEqual(a, b);
    assert.equal(new Set(a.map((p) => p.id)).size, pick.length);
    assert.deepEqual(
      [...a.slice(0, K), ...b.slice(K, 2 * K)],
      a.slice(0, 2 * K),
    );
    assert.equal(
      a.some((p) => p.id === "004"),
      false,
    );
  }
});
test("ranker accepts no author, profile history, impression log or simulator grades", () => {
  const { posts, labels } = community(160, false, 11),
    before = rank("candidateSlate", posts, ctx).map((p) => p.id);
  assert.deepEqual(
    Object.keys(posts[0]!).sort(),
    [
      "id",
      "created",
      "up",
      "down",
      "tags",
      "kind",
      "solved",
      "visibleReplies",
    ].sort(),
  );
  labels.clear();
  assert.deepEqual(
    rank("candidateSlate", posts, ctx).map((p) => p.id),
    before,
  );
  const mixed = Array.from({ length: 30 }, (_, i) =>
    post(String(i).padStart(2, "0"), { tags: [i < 15 ? "science" : "music"] }),
  );
  const baseTopics = new Set(
    rank("candidateBase", mixed, ctx)
      .slice(0, K)
      .map((p) => p.tags[0]),
  ).size;
  assert.ok(
    baseTopics <
      new Set(
        rank("candidateSlate", mixed, ctx)
          .slice(0, K)
          .map((p) => p.tags[0]),
      ).size,
  );
});
test("discounted metrics and simulation invariants", () => {
  assert.equal(gini([0, 0, 1]), 2 / 3);
  assert.equal(gini([1, 1, 1]), 0);
  assert.equal(dcg([1]), 1);
  assert.ok(dcg([1, 0]) > dcg([0, 1]));
  assert.equal(jaccard([post("x"), post("y")], [post("y"), post("z")]), 1 / 3);
  assert.equal(seeds.length, 8);
  assert.equal(scales.length, 3);
  for (let i = 0; i < themes.length; i++) {
    const warm = profile(i, false),
      cold = profile(i, true);
    assert.ok(warm.c.interests.has(themes[i]!));
    assert.equal(cold.c.interests.size, 0);
    assert.deepEqual(warm.affinities, cold.affinities);
  }
  const a = community(160, false, 11),
    b = community(160, true, 11);
  assert.deepEqual(a.labels, b.labels);
  assert.deepEqual(community(160, false, 11), a);
  assert.ok(
    a.incoming.every((p) => p.created > NOW && p.created <= NOW + HOUR),
  );
  for (const p of a.posts) {
    const t = a.labels.get(p.id)!;
    if (t.newcomer)
      assert.ok(p.created >= NOW - 7 * DAY && t.publicAuthor !== null);
    for (const w of worlds) {
      const val = utility(p, t, profile(0, false).affinities, w);
      assert.ok(val >= 0 && val <= 1);
    }
  }
});
test("ordinary World/Interests, every page, match the real application SQL", () => {
  const db = openDatabase(":memory:");
  try {
    const posts: Post[] = [],
      hidden = new Set<string>(),
      tags = ["technology", "music", "life"];
    transaction(db, () => {
      const user = db.prepare(
        "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
      );
      for (const u of [
        "viewer",
        "writer",
        "blocked",
        "retired",
        ...Array.from({ length: 13 }, (_, i) => "voter" + i),
      ])
        user.run(u, u, NOW - DAY);
      db.prepare("UPDATE identities SET deleted_at=? WHERE id='retired'").run(
        NOW,
      );
      db.exec(
        "INSERT INTO blocks(owner,target) VALUES('blocked','viewer'); INSERT INTO channel_settings(identity_id,channel,subscribed) VALUES ('viewer','technology',1); INSERT INTO channel_settings(identity_id,channel,muted) VALUES ('viewer','life',1)",
      );
      const pub = db.prepare(
        "INSERT INTO posts(id,author,title,body,type,created_at,anonymous) VALUES(?,?,'Fixture','','Question',?,?)",
      );
      const chan = db.prepare(
        "INSERT INTO post_channels(post,channel,priority) VALUES(?,?,?)",
      );
      const vote = db.prepare(
        "INSERT INTO votes(identity_id,post,value) VALUES(?,?,?)",
      );
      const mute = db.prepare(
        "INSERT INTO post_settings(identity_id,post,muted) VALUES('viewer',?,1)",
      );
      // Fractional ages where seemingly equivalent arithmetic can split SQLite ties.
      for (const [id, minutes, net, tag] of [
        ["older-a", 599, 0, "technology"],
        ["newer-a", 239, -1, "technology"],
        ["older-b", 554, -1, "technology"],
        ["newer-b", 194, 6, "music"],
      ] as const) {
        const created = NOW - minutes * 60_000;
        pub.run(id, "writer", created, 0);
        chan.run(id, tag, 0);
        for (let i = 0; i < Math.abs(net); i++)
          vote.run("voter" + i, id, Math.sign(net));
        posts.push(
          post(id, {
            created,
            tags: [tag],
            up: Math.max(0, net),
            down: Math.max(0, -net),
          }),
        );
      }
      for (let i = 0; i < 660; i++) {
        const id = String(i).padStart(4, "0"),
          author =
            i % 13 === 0 ? "blocked" : i % 23 === 0 ? "retired" : "writer";
        const tag = tags[i % 3]!,
          ts = NOW - (Math.floor(i / 4) * HOUR) / 2,
          signed = (i % 25) - 12,
          both = i % 5 === 0 && tag !== "technology";
        const p = post(id, {
          created: ts,
          tags: both ? [tag, "technology"] : [tag],
          up: Math.max(signed, 0),
          down: Math.max(-signed, 0),
        });
        pub.run(id, author, ts, i % 6 === 0 ? 1 : 0);
        chan.run(id, tag, 0);
        if (both) chan.run(id, "technology", 1);
        if (i % 29 === 0) mute.run(id);
        if (i % 29 === 0 || tag === "life" || author !== "writer")
          hidden.add(id);
        for (let k = 0; k < Math.abs(signed); k++)
          vote.run("voter" + k, id, Math.sign(signed));
        posts.push(p);
      }
    });
    const context = { now: NOW, interests: new Set(["technology"]) },
      pool = candidates(posts, NOW, (p) => !hidden.has(p.id));
    for (const view of ["world", "interests"] as const) {
      const expected = rank(view, pool, context).map((p) => p.id),
        actual: string[] = [];
      for (let page = 1; page <= 50; page++) {
        const res = feed(db, "viewer", { view, q: "", page }, NOW);
        actual.push(...res.posts.map((p) => p.id));
        if (!res.next) break;
      }
      if (view === "interests") {
        for (const pair of ["a", "b"]) {
          const older = pool.find((p) => p.id === "older-" + pair)!;
          const newer = pool.find((p) => p.id === "newer-" + pair)!;
          assert.equal(
            score(view, older, context),
            score(view, newer, context),
          );
          assert.ok(actual.includes(older.id) && actual.includes(newer.id));
          assert.ok(actual.indexOf(newer.id) < actual.indexOf(older.id));
        }
      }
      assert.deepEqual(actual, expected);
      assert.ok(actual.length > 300 && actual.length < 600);
    }
  } finally {
    db.close();
  }
});
test("the documented CLI reproduces the checked-in synthetic table byte for byte", () => {
  const run = fileURLToPath(new URL("./run.ts", import.meta.url));
  assert.equal(
    execFileSync(process.execPath, [run], { encoding: "utf8" }),
    readFileSync(new URL("./reference.tsv", import.meta.url), "utf8"),
  );
});
