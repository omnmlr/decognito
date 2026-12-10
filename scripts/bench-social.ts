import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createApp } from "../server/app.ts";
import { openDatabase, transaction } from "../server/db.ts";
import { createPost } from "../server/social.ts";

const origin = "http://localhost:3000";
const db = openDatabase(":memory:");
const app = createApp(db, origin);
const now = Date.now();
const posts: string[] = [];
const authors = Array.from({ length: 100 }, () => randomUUID());
transaction(db, () => {
  const insert = db.prepare(
    "INSERT INTO identities(id, username, created_at) VALUES (?, ?, ?)",
  );
  for (const [index, id] of authors.entries())
    insert.run(id, `reader${index}`, now - index * 600_000);
});
for (let index = 0; index < 2000; index++) {
  const author = authors[index % authors.length]!;
  posts.push(
    createPost(
      db,
      author,
      {
        title: `Notes from reading group ${index}`,
        body:
          index % 5 === 0
            ? "What helped you understand the history of the Renaissance?"
            : "A small library with people talking about books.",
        type: "Discussion",
        context: "",
        channels: [index % 3 === 0 ? "life" : "literature"],
      },
      now - index * 900_000,
    ),
  );
}
transaction(db, () => {
  const insert = db.prepare(
    "INSERT INTO replies(id, post, author, body, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const vote = db.prepare("INSERT INTO votes VALUES (?, ?, ?)");
  for (const [index, post] of posts.entries()) {
    for (let item = 0; item < 5; item++) {
      const author = authors[(index + 1 + item) % authors.length]!;
      insert.run(
        randomUUID(),
        post,
        author,
        item === 1 && index % 7 === 0
          ? "I preferred the translation"
          : "I’ve been reading about this recently.",
        now - index * 900_000 + 120_000,
      );
      vote.run(author, post, item < 4 ? 1 : -1);
    }
  }
});

const paths = [
  "/posts",
  "/posts?view=latest&channel=literature",
  "/posts?q=Renaissance",
  "/posts?q=translation",
  `/posts/${posts[23]}/replies`,
];
const samples = new Map(paths.map((path) => [path, [] as number[]]));
const runAt = performance.now();
await Promise.all(
  Array.from({ length: 12 }, async (_, lane) => {
    for (let index = 0; index < 50; index++) {
      const path = paths[(lane + index) % paths.length]!;
      const started = performance.now();
      const response = await app.request(
        origin + "/api/v1" + path,
        {},
        { incoming: { socket: { remoteAddress: `192.0.2.${lane + 1}` } } },
      );
      if (!response.ok) throw new Error(`Unexpected HTTP ${response.status}`);
      await response.text();
      samples.get(path)!.push(performance.now() - started);
    }
  }),
);
const elapsed = performance.now() - runAt;
console.log(
  "In-memory SQLite, Hono request path, 100 identities / 2,000 posts / 10,000 replies / 10,000 votes",
);
for (const [path, results] of samples) {
  results.sort((a, b) => a - b);
  console.log(
    `${path}: median ${results[60]!.toFixed(1)} ms, P95 ${results[113]!.toFixed(1)} ms`,
  );
}
console.log(
  `600 responses in ${(elapsed / 1000).toFixed(2)} s, ${(600_000 / elapsed).toFixed(1)} responses/s`,
);
db.close();
