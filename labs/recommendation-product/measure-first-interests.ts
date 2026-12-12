/** Alternating, in-process reads of ordinary signed-in Interests. No listener or external data. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "../../server/app.ts";
import { sessions } from "../../server/auth.ts";
import { openDatabase, transaction } from "../../server/db.ts";

if (!process.argv[2])
  throw new Error("Pass the directory of a trusted parent checkout.");
// Default to the historical first-page comparison. A later page can have
// no rows even after scoring an entire eligible pool.
const requested = process.argv.slice(3).find((x) => x.startsWith("--page="));
const page = requested ? Number(requested.slice("--page=".length)) : 1;
assert(Number.isInteger(page) && page >= 1 && page <= 50);
const parent: typeof createApp = (
  await import(pathToFileURL(resolve(process.argv[2], "server/app.ts")).href)
).createApp;
const now = Date.UTC(2026, 0, 20),
  origin = "https://localhost",
  samples = 80;
const fixtures = [
  // name, history, reader settings, ballots/post, visible replies/post
  ["tiny", 50, 0, 0, 0],
  ["sparse", 600, 0, 0, 0],
  ["one", 600, 1, 5, 4],
  ["three-tags", 600, 1, 5, 4],
  ["mixed", 6000, 8, 5, 4],
  ["many", 600, 24, 5, 4],
  ["selective", 600, 1, 64, 24],
  ["tied", 600, 1, 64, 24],
  ["negative", 600, 1, 64, 24],
  ["reverse", 600, 1, 64, 24],
] as const;
type Fixture = (typeof fixtures)[number];
function seed(
  db: ReturnType<typeof openDatabase>,
  [name, history, settings, votes, replies]: Fixture,
) {
  const identity = db.prepare(
    "INSERT INTO identities(id,username,created_at) VALUES (?,?,1)",
  );
  for (const id of [
    "reader",
    "author",
    ...Array.from({ length: votes }, (_, i) => "voter" + i),
  ])
    identity.run(id, id);
  const slugs = db
    .prepare("SELECT slug FROM channels ORDER BY (slug='science') DESC, slug")
    .all()
    .map((v) => String(v.slug));
  const preference = db.prepare(
    "INSERT INTO channel_settings(identity_id,channel,subscribed,muted) VALUES ('reader',?,?,?)",
  );
  for (let i = 0; i < settings; i++)
    preference.run(slugs[i]!, Number(i % 4 !== 3), Number(i % 7 === 6));
  const post = db.prepare(
    "INSERT INTO posts(id,author,title,body,type,created_at) VALUES(?,'author',?,'','Discussion',?)",
  );
  const channel = db.prepare("INSERT INTO post_channels VALUES(?,?,?)");
  const vote = db.prepare("INSERT INTO votes VALUES(?,?,?)");
  const reply = db.prepare(
    "INSERT INTO replies(id,post,author,body,created_at) VALUES(?,?,'author','fixture',?)",
  );
  for (let i = 0; i < history; i++) {
    const ordered = ["selective", "negative", "tied", "reverse"].includes(name);
    const id =
      "p" +
      (ordered
        ? name === "reverse"
          ? history - i
          : i
        : Math.imul(i, 0x9e3779b1) >>> 0
      )
        .toString(16)
        .padStart(8, "0");
    const age = name === "tied" ? 0 : i * 60_000;
    post.run(id, id, now - age);
    if (name === "mixed" || name === "many" || name === "three-tags") {
      for (let k = 0; k < (name === "many" ? 1 : 3); k++)
        channel.run(id, slugs[(i + k * 5) % slugs.length]!, k);
    } else
      channel.run(
        id,
        name === "tied" || name === "negative" || name === "reverse" || i % 3
          ? "science"
          : "life",
        0,
      );
    if (i >= 600) continue;
    for (let j = 0; j < votes; j++) {
      // Negative or net-zero ties deny any ballot-ceiling shortcut. Reverse:
      // older groups have better net votes, working against recency-first scans.
      const value =
        name === "negative"
          ? -1
          : name === "tied"
            ? j % 2
              ? 1
              : -1
            : name === "reverse"
              ? j < 29 + Math.max(0, Math.floor((i - history + 112) / 16))
                ? 1
                : -1
              : (i + j) % 4
                ? 1
                : -1;
      vote.run("voter" + j, id, value);
    }
    for (let k = 0; k < replies; k++)
      reply.run("r" + i + "-" + k, id, now - age + k + 1);
  }
}
function ms(xs: number[], q: number) {
  return Number(
    xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * q) - 1]!.toFixed(3),
  );
}
for (const fixture of fixtures) {
  const db = openDatabase(":memory:");
  try {
    transaction(db, () => seed(db, fixture));
    const apps = [
      parent(db, origin, () => now),
      createApp(db, origin, () => now),
    ];
    const cookie =
      "__Host-decognito=" + sessions(db, true, () => now).create("reader");
    const read = async (k: number) => {
      const response = await apps[k]!.request(
        origin + "/api/v1/posts?view=interests&page=" + page,
        { headers: { Cookie: cookie } },
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    };
    const expected = await read(0);
    assert.deepEqual(await read(1), expected);
    // Count aggregate inputs and preference flag evaluations separately from timing.
    const prepare = db.prepare.bind(db);
    let flagTests = 0,
      ballots = 0,
      replies = 0,
      pages = 0;
    db.function("countFlag", (v) => {
      flagTests++;
      return Number(v);
    });
    db.function("countBallot", (v) => {
      ballots++;
      return Number(v);
    });
    db.function("countReply", () => ++replies);
    db.prepare = (sql: string) => {
      if (!sql.includes("LIMIT 16 OFFSET")) return prepare(sql);
      pages++;
      if (process.argv.includes("--plans"))
        console.error(
          prepare("EXPLAIN QUERY PLAN " + sql)
            .all("reader", now - 30 * 86_400_000, now, (page - 1) * 15)
            .map((row) => row.detail)
            .join("\n"),
        );
      return prepare(
        sql
          .replace(
            /\b((?:cs\.)?(?:muted|subscribed)) = 1/g,
            "countFlag($1) = 1",
          )
          .replaceAll("SUM(value)", "SUM(countBallot(value))")
          .replaceAll("(SELECT COUNT(*)", "(SELECT COUNT(countReply())"),
      );
    };
    const counts = [];
    try {
      for (const k of [0, 1]) {
        flagTests = ballots = replies = pages = 0;
        assert.deepEqual(await read(k), expected);
        assert.equal(pages, 1);
        if (fixture[2]) assert.ok(flagTests > 0);
        if (fixture[3]) assert.ok(ballots > 0);
        if (fixture[4] && expected.posts.length) assert.ok(replies > 0);
        counts.push({ flagTests, ballots, replies });
      }
    } finally {
      db.prepare = prepare;
    }
    const timings: number[][] = [[], []];
    for (let pair = 0; pair < samples + 12; pair++) {
      for (const k of pair % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        await read(k);
        if (pair >= 12) timings[k]!.push(performance.now() - start);
      }
    }
    console.log(
      JSON.stringify({
        fixture,
        page,
        returned: expected.posts.length,
        samples,
        arms: ["parent", "candidate"],
        counts,
        ms: timings.map((t) => ({ p50: ms(t, 0.5), p95: ms(t, 0.95) })),
      }),
    );
  } finally {
    db.close();
  }
}
