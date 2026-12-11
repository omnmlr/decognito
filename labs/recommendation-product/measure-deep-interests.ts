/** Offline synthetic harness for the exact application SQL, cookie and DTOs. Uses an in-memory database and no network listener. */
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { createApp } from "../../server/app.ts";
import { sessions } from "../../server/auth.ts";
import { openDatabase, transaction } from "../../server/db.ts";

if (!process.argv[2])
  throw new Error("Pass the path to a trusted parent checkout.");
const before: typeof createApp = (
  await import(pathToFileURL(resolve(process.argv[2], "server/app.ts")).href)
).createApp;

const now = Date.UTC(2026, 0, 20),
  viewer = "reader",
  origin = "https://localhost";

async function run(
  history: number,
  ballots: number,
  replies: number,
  page: number,
) {
  const db = openDatabase(":memory:");
  try {
    transaction(db, () => {
      const identity = db.prepare(
        "INSERT INTO identities(id,username,created_at) VALUES (?,?,1)",
      );
      for (const id of [
        "reader",
        "author",
        ...Array.from({ length: ballots }, (_, i) => "voter" + i),
      ])
        identity.run(id, id);
      db.exec(
        "INSERT INTO channel_settings(identity_id,channel,subscribed) VALUES ('reader','science',1)",
      );
      const post = db.prepare(
        "INSERT INTO posts(id,author,title,body,type,created_at) VALUES(?,'author',?,'',?,?)",
      );
      const channel = db.prepare("INSERT INTO post_channels VALUES(?,?,0)");
      const vote = db.prepare("INSERT INTO votes VALUES(?,?,?)");
      const reply = db.prepare(
        "INSERT INTO replies(id,post,author,body,created_at) VALUES(?,?,'author','fixture',?)",
      );
      for (let i = 0; i < history; i++) {
        const id = "p" + String(i).padStart(5, "0");
        const age = i * 60_000;
        post.run(id, id, i % 4 === 0 ? "Help" : "Discussion", now - age);
        channel.run(id, i % 3 === 0 ? "life" : "science");
        if (i < 600) {
          for (let j = 0; j < ballots; j++)
            vote.run("voter" + j, id, (i + j) % 4 ? 1 : -1);
          for (let k = 0; k < replies; k++)
            reply.run("r" + i + "u" + k, id, now - age + k + 1);
        }
      }
    });

    const apps = [
        before(db, origin, () => now),
        createApp(db, origin, () => now),
      ],
      route = "/api/v1/posts?view=interests&page=" + page;
    const cookie =
      "__Host-decognito=" + sessions(db, true, () => now).create(viewer);
    const read = async (k: number) => {
      const r = await apps[k]!.request(origin + route, {
        headers: { Cookie: cookie },
      });
      assert.equal(r.status, 200);
      return await r.json();
    };
    assert.deepEqual(await read(0), await read(1));
    const prep = db.prepare.bind(db);
    let vote = 0,
      count = 0;
    db.function("meterVote", (v) => {
      vote++;
      return Number(v);
    });
    db.function("meterReply", () => {
      count++;
      return 1;
    });
    db.prepare = (sql: string) =>
      prep(
        sql.includes("LIMIT 16 OFFSET")
          ? sql
              .replaceAll("SUM(value)", "SUM(meterVote(value))")
              .replaceAll("(SELECT COUNT(*)", "(SELECT COUNT(meterReply())")
          : sql,
      );
    // A second, untimed pass counts inputs to the vote SUM and visible-reply COUNT
    // in each actual page statement, not execution time or total SQLite instructions.
    const meters = [];
    try {
      for (let i = 0; i < 2; i++) {
        vote = 0;
        count = 0;
        await read(i);
        meters.push({ ballotInputs: vote, visibleReplyInputs: count });
      }
    } finally {
      db.prepare = prep;
    }
    const samples: number[][] = [[], []];
    for (let j = 0; j < 30; j++) {
      for (const k of j % 2 ? [1, 0] : [0, 1]) {
        const t = performance.now();
        await read(k);
        if (j >= 6) samples[k]!.push(performance.now() - t);
      }
    }
    console.log(
      JSON.stringify({
        history,
        ballots,
        replies,
        page,
        arms: ["parent", "candidate"],
        samplesPerArm: 24,
        meters,
        ms: samples.map((a) =>
          [0.5, 0.95].map((q) =>
            Number(
              a
                .toSorted((x, y) => x - y)
                [Math.ceil(a.length * q) - 1]!.toFixed(2),
            ),
          ),
        ),
      }),
    );
  } finally {
    db.close();
  }
}
for (const [ballots, replies] of [
  [0, 0],
  [64, 24],
] as const)
  for (const page of [1, 2, 10, 39]) await run(600, ballots, replies, page);
