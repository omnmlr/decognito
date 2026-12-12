/** Differential verification on synthetic data only. Argument: a separate trusted checkout of the pre-change parent. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openDatabase, transaction } from "../../server/db.ts";
import { feed } from "../../server/social.ts";
import { feedQuery } from "../../src/contracts.ts";

const directory = process.argv[2];
if (!directory)
  throw new Error(
    "Pass the path to a trusted parent checkout as the only argument.",
  );
const previous: typeof feed = (
  await import(pathToFileURL(resolve(directory, "server/social.ts")).href)
).feed;
const db = openDatabase(":memory:"),
  now = Date.UTC(2026, 0, 20);
try {
  transaction(db, () => {
    const ident = db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES(?,?,0)",
    );
    for (const id of ["lake", "moss", "stone", "river"]) ident.run(id, id);
    db.exec(
      "INSERT INTO channel_settings(identity_id,channel,subscribed,muted) VALUES ('lake','science',1,0),('moss','music',1,0),('moss','life',0,1); INSERT INTO blocks VALUES ('moss','stone'); INSERT INTO friends VALUES ('lake','river')",
    );
    const post = db.prepare(
      "INSERT INTO posts(id,author,title,body,type,created_at,solved,anonymous) VALUES(?,?,?,'compare',?,?,?,?)",
    );
    const channel = db.prepare("INSERT INTO post_channels VALUES (?,?,0)");
    const vote = db.prepare("INSERT INTO votes VALUES (?,?,?)");
    const reply = db.prepare(
      "INSERT INTO replies(id,post,author,body,created_at) VALUES(?,?,'stone','fixture',?)",
    );
    const prefs = db.prepare("INSERT INTO post_settings VALUES ('lake',?,?,?)");
    for (let i = 0; i < 780; i++) {
      const id = "p" + String(i).padStart(4, "0"),
        type = i % 3 === 0 ? "Help" : i % 4 === 0 ? "Question" : "Discussion";
      const age =
        i % 11 === 0 ? 4 * 3600000 : Math.floor(i / 2) * 60000 + (i % 3);
      post.run(
        id,
        i % 7 === 0 ? "stone" : "river",
        "topic " + (i % 9),
        type,
        now - age,
        Number(type !== "Discussion" && i % 17 === 0),
        Number(i % 8 === 0),
      );
      channel.run(id, ["life", "science", "music"][i % 3]!);
      if (i % 6 === 0) vote.run("lake", id, -1);
      if (i % 5 === 0) vote.run("moss", id, 1);
      if (i % 13 === 0) reply.run("r" + i, id, now - age + 1);
      if (i % 12 === 0)
        prefs.run(id, Number(i % 24 === 0), Number(i % 36 === 0));
    }
  });
  let comparisons = 0,
    statements = 0,
    optimizedStatements = 0;
  const prepare = db.prepare.bind(db);
  let seen: string[] = [];
  // Every DTO must match. Only signed-in Interests continuation SQL may change; check that
  // every other executed statement remains identical modulo whitespace.
  db.prepare = (sql: string) => {
    seen.push(sql.replace(/\s+/g, ""));
    return prepare(sql);
  };
  for (const viewer of ["", "lake", "moss"])
    for (const view of ["world", "interests", "saved", "friends"])
      for (const page of [1, 2, 13, 40])
        for (const extra of [
          {},
          { sort: "popular" },
          { sort: "recent" },
          { status: "unanswered" },
          { status: "solved" },
          { type: "Question" },
          { q: "compare" },
          { author: "river" },
          { channel: "science" },
        ]) {
          const filters = feedQuery.parse({ view, page, ...extra });
          seen = [];
          const expected = previous(db, viewer, filters, now),
            before = seen;
          seen = [];
          const got = feed(db, viewer, filters, now);
          assert.deepEqual(got, expected);
          assert.equal(seen.length, before.length);
          for (const [idx, sql] of seen.entries()) {
            if (sql === before[idx]) continue;
            assert.ok(
              viewer &&
                view === "interests" &&
                page > 1 &&
                !filters.sort &&
                !filters.author &&
                !filters.q &&
                !filters.channel,
            );
            assert.ok(
              idx === 0 &&
                sql.startsWith("WITHpageAS(") &&
                before[idx]?.startsWith("WITHpageASMATERIALIZED("),
            );
            optimizedStatements++;
          }
          comparisons++;
          statements += seen.length;
        }
  assert.equal(optimizedStatements, 24);
  db.prepare = prepare;
  // Keep the original 432-way grid comparable. Separately exercise live
  // changes and clocks at both ends of the window against the same parent.
  const hour = 3_600_000,
    ageLimit = 30 * 24 * hour;
  db.exec(`
    UPDATE identities SET feed_enabled=0 WHERE id='lake';
    INSERT INTO blocks VALUES ('stone','lake');
    UPDATE replies SET deleted_at=1,body='' WHERE rowid%2=0;
    UPDATE posts SET created_at=${now}-CASE rowid%6
      WHEN 0 THEN 0 WHEN 1 THEN 1 WHEN 2 THEN ${72 * hour}
      WHEN 3 THEN ${ageLimit} WHEN 4 THEN ${ageLimit - 1} ELSE ${ageLimit + 1} END;
  `);
  let edgeComparisons = 0;
  for (const change of [
    // Reverse and forward blocks; then retirement without either block.
    "ANALYZE",
    "DELETE FROM blocks; UPDATE identities SET deleted_at=1 WHERE id='stone'",
    "UPDATE channel_settings SET muted=1,subscribed=1 WHERE identity_id='lake'",
    "UPDATE identities SET deleted_at=1 WHERE id='river'",
  ]) {
    db.exec(change);
    for (const viewer of ["lake", "moss"])
      for (const elapsed of [-1, 0, 1, 72 * hour, ageLimit, ageLimit + 1])
        for (const extra of [
          {},
          { type: "Help" },
          { status: "solved" },
          { status: "unanswered" },
          { type: "Question", status: "unanswered" },
        ]) {
          for (const page of [1, 2, 3, 10, 20, 40, 50]) {
            const filters = feedQuery.parse({ ...extra, page });
            assert.deepEqual(
              feed(db, viewer, filters, now + elapsed),
              previous(db, viewer, filters, now + elapsed),
            );
            edgeComparisons++;
          }
        }
  }
  console.log(
    JSON.stringify({
      comparisons,
      edgeComparisons,
      unchangedStatements: statements - optimizedStatements,
      optimizedStatements,
      syntheticPosts: 780,
      viewers: 3,
      views: 4,
      pages: 4,
      filterVariants: 9,
    }),
  );
} finally {
  db.close();
}
