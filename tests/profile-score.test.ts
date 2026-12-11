import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, transaction } from "../server/db.ts";
import {
  profileDisplayScore,
  profileScoreHidden,
  setProfileScoreHidden,
} from "../server/profile-score.ts";

let db: ReturnType<typeof openDatabase>;

beforeEach(() => {
  db = openDatabase(":memory:");
  const identity = db.prepare(
    "INSERT INTO identities(id, username, created_at) VALUES (?, ?, 1)",
  );
  for (const name of ["writer", "reader1", "reader2", "reader3", "reader4"])
    identity.run(name, name);
});

afterEach(() => db.close());

function insertPost(id: string, anonymous = 0) {
  db.prepare(
    "INSERT INTO posts(id, author, title, body, type, created_at, anonymous) VALUES (?, 'writer', 'Topic', '', 'Discussion', 1, ?)",
  ).run(id, anonymous);
}

function vote(user: string, post: string, score: 1 | -1) {
  db.prepare("INSERT INTO votes VALUES (?, ?, ?)").run(user, post, score);
}

function displayed() {
  return db
    .prepare(
      `SELECT ${profileDisplayScore} AS score FROM identities u WHERE u.id = 'writer'`,
    )
    .get()?.score;
}

describe("profile presentation score", () => {
  it("uses net named-post votes; anonymous posts and emoji do not contribute", () => {
    insertPost("discussion");
    insertPost("anonymous", 1);
    for (const reader of ["reader1", "reader2", "reader3"])
      vote(reader, "discussion", 1);
    vote("reader4", "discussion", -1);
    vote("reader1", "anonymous", 1);
    vote("reader2", "anonymous", 1);
    db.prepare("INSERT INTO reactions VALUES (?, ?, ?)").run(
      "reader4",
      "discussion",
      "👍",
    );
    expect(displayed()).toBe(2);
  });

  it("floors only the display, retaining the existing signed votes", () => {
    expect(displayed()).toBe(1);
    insertPost("discussion");
    vote("reader1", "discussion", -1);
    vote("reader2", "discussion", -1);
    expect(displayed()).toBe(1);
    expect(db.prepare("SELECT SUM(value) AS net FROM votes").get()?.net).toBe(
      -2,
    );
  });

  it("redacts a hidden score and idempotently restores visibility", () => {
    insertPost("discussion");
    for (const reader of ["reader1", "reader2", "reader3"])
      vote(reader, "discussion", 1);
    expect(profileScoreHidden(db, "writer")).toBe(false);
    expect(displayed()).toBe(3);
    transaction(db, () => setProfileScoreHidden(db, "writer", true));
    transaction(db, () => setProfileScoreHidden(db, "writer", true));
    expect(profileScoreHidden(db, "writer")).toBe(true);
    expect(profileScoreHidden(db, "reader1")).toBe(false);
    expect(displayed()).toBeNull();
    transaction(db, () => setProfileScoreHidden(db, "writer", false));
    expect(displayed()).toBe(3);
  });
});

it("upgrades and reopens an existing v6 file without changing identity or attribution", () => {
  const dir = mkdtempSync(join(tmpdir(), "decognito-profile-upgrade-"));
  const file = join(dir, "fixture.sqlite");
  try {
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec("PRAGMA foreign_keys = ON;");
      for (const number of ["001", "002", "003", "005", "006"]) {
        legacy.exec(
          readFileSync(
            new URL(`../server/migrations/${number}.sql`, import.meta.url),
            "utf8",
          ),
        );
      }
      legacy.exec(
        "INSERT OR IGNORE INTO reserved_username_terms VALUES ('nobody');",
      );
      legacy.exec(
        "INSERT INTO identities(id, username, created_at) VALUES ('writer','writer',1);",
      );
      legacy.exec(
        "INSERT INTO posts(id, author, title, body, type, created_at, anonymous) VALUES ('private-byline','writer','Topic','','Discussion',1,1);",
      );
      legacy.exec("PRAGMA user_version = 6;");
    } finally {
      legacy.close();
    }
    for (let n = 0; n < 2; n++) {
      const upgraded = openDatabase(file);
      try {
        expect(
          upgraded.prepare("PRAGMA user_version").get()?.user_version,
        ).toBe(7);
        expect(
          upgraded.prepare("SELECT author, anonymous FROM posts").get(),
        ).toEqual({ author: "writer", anonymous: 1 });
        expect(profileScoreHidden(upgraded, "writer")).toBe(n > 0);
        transaction(upgraded, () =>
          setProfileScoreHidden(upgraded, "writer", true),
        );
        expect(
          upgraded.prepare("PRAGMA foreign_key_check").get(),
        ).toBeUndefined();
      } finally {
        upgraded.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
