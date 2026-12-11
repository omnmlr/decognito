import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { openDatabase } from "../server/db.ts";
import { visibleReplyPage } from "../server/reply-interaction-page.ts";

it("returns a single read snapshot across a concurrent WAL commit, without pinning the writer", () => {
  const dir = mkdtempSync(join(tmpdir(), "decognito-reply-snapshot-"));
  const path = join(dir, "fixture.sqlite");
  const db = openDatabase(path);
  const writer = new DatabaseSync(path);
  try {
    const post = randomUUID();
    const reply = randomUUID();
    db.exec(
      "INSERT INTO identities(id, username, created_at) VALUES ('writer', 'pineleaf', 1), ('reader', 'lakebird', 2)",
    );
    db.prepare(
      "INSERT INTO posts(id,author,title,body,type,created_at) VALUES(?, 'writer', 'Arrival', 'Some notes', 'Discussion', 3)",
    ).run(post);
    db.prepare(
      "INSERT INTO replies(id,post,author,body,created_at) VALUES (?, ?, 'writer','A reply', 4)",
    ).run(reply, post);
    const original = db.prepare.bind(db);
    let concurrentWrites = 0;
    const intercepted = vi.spyOn(db, "prepare").mockImplementation((sql) => {
      if (sql.includes("WITH visible_replies")) {
        writer
          .prepare("INSERT INTO reply_votes VALUES ('reader', ?, 1)")
          .run(reply);
        writer.prepare("INSERT INTO blocks VALUES ('reader', 'writer')").run();
        concurrentWrites++;
      }
      return original(sql);
    });
    const page = visibleReplyPage(db, post, 1, () => "reader");
    intercepted.mockRestore();
    expect(concurrentWrites).toBe(1);
    expect(page?.replies).toHaveLength(1);
    expect(page?.replies[0]).toMatchObject({
      id: reply,
      interactions: { score: 0, vote: 0, reactions: [] },
    });
    expect(visibleReplyPage(db, post, 1, () => "reader")).toBeUndefined();
    expect(
      visibleReplyPage(db, post, 1, () => undefined)?.replies[0],
    ).toMatchObject({
      id: reply,
      interactions: { score: 1, vote: 0, reactions: [] },
    });
    expect(db.isTransaction).toBe(false);
    expect(() =>
      visibleReplyPage(db, post, 1, () => {
        throw new Error("synthetic cancellation");
      }),
    ).toThrow("synthetic cancellation");
    expect(db.isTransaction).toBe(false);
  } finally {
    writer.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
