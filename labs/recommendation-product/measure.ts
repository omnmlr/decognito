/** Offline synthetic harness for the exact application SQL, cookie and DTOs. Never opens a file or a network socket. */
import { performance } from "node:perf_hooks";
import { createApp } from "../../server/app.ts";
import { sessions } from "../../server/auth.ts";
import { openDatabase, transaction } from "../../server/db.ts";

const now = Date.UTC(2026, 0, 20),
  viewer = "reader",
  origin = "https://localhost";
const paths = ["/posts?view=interests", "/preview/interests/opportunity"];
async function run(history: number, ballots: number) {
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
          if (i % 8 === 0) reply.run("r" + i, id, now - age + 1);
        }
      }
    });
    const app = createApp(db, origin, () => now, undefined, {
      opportunityFeedPreview: true,
    });
    const cookie =
      "__Host-decognito=" + sessions(db, true, () => now).create(viewer);
    async function read(index: number) {
      const start = performance.now();
      const response = await app.request(origin + "/api/v1" + paths[index], {
        headers: { Cookie: cookie },
      });
      if (response.status !== 200)
        throw new Error("Unexpected preview response: " + response.status);
      const body = await response.json();
      if (body.posts.length !== 15 || !body.next)
        throw new Error("Synthetic page incomplete");
      return performance.now() - start;
    }
    // Capture only the read-only page-producing statements from this synthetic connection.
    const original = db.prepare.bind(db),
      observed: string[] = [];
    db.prepare = (sql: string) => {
      if (sql.includes("LIMIT 16 OFFSET")) observed.push(sql);
      return original(sql);
    };
    try {
      await read(0);
      await read(1);
    } finally {
      db.prepare = original;
    }
    if (observed.length !== 2)
      throw new Error("Could not identify both actual page statements");
    const plans = observed.map((sql) =>
      original("EXPLAIN QUERY PLAN " + sql)
        .all(viewer, now - 30 * 86_400_000, now, 0)
        .map((v) => String(v.detail)),
    );
    const samples: number[][] = [[], []];
    for (let i = 0; i < 48; i++) {
      for (const k of i % 2 ? [1, 0] : [0, 1]) {
        const ms = await read(k);
        if (i >= 8) samples[k]!.push(ms);
      }
    }
    const quantile = (a: number[], q: number) =>
      Number(
        a.toSorted((x, y) => x - y)[Math.ceil(a.length * q) - 1]!.toFixed(2),
      );
    const result = {
      history,
      ballotsPerRecentPost: ballots,
      eligibleWindowRows: Math.min(history, 600),
      samplesPerArm: 40,
      arms: samples.map((s, i) => ({
        path: paths[i],
        p50ms: quantile(s, 0.5),
        p95ms: quantile(s, 0.95),
        queryPlanSteps: plans[i]!.length,
        usesRecentIndex: plans[i]!.some((v) => v.includes("posts_recent")),
        indexedVoteLookups: plans[i]!.filter((v) =>
          v.includes("USING INDEX votes_post"),
        ).length,
        basePostPkSearchSites: plans[i]!.filter((v) =>
          v.includes("sqlite_autoindex_posts_1 (id=?)"),
        ).length,
        tempSortSites: plans[i]!.filter((v) =>
          v.includes("TEMP B-TREE FOR ORDER BY"),
        ).length,
      })),
    };
    console.log(JSON.stringify(result));
    if (process.argv.includes("--plans"))
      for (let i = 0; i < 2; i++)
        console.log(paths[i] + "\n" + plans[i]!.join("\n"));
  } finally {
    db.close();
  }
}
for (const [history, ballots] of [
  [600, 0],
  [6000, 0],
  [6000, 12],
] as const)
  await run(history, ballots);
