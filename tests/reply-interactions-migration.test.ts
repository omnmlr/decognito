import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openDatabase, transaction } from "../server/db.ts";
import { reservedNames } from "../src/usernames.ts";

function withV5(run: (file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "decognito-reply-upgrade-"));
  const file = join(dir, "fixture.sqlite");
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA foreign_keys=ON;");
      transaction(db, () => {
        for (const name of ["001", "002", "003"])
          db.exec(
            readFileSync(
              new URL(`../server/migrations/${name}.sql`, import.meta.url),
              "utf8",
            ),
          );
        const reserve = db.prepare(
          "INSERT INTO reserved_username_terms(term) VALUES (?)",
        );
        for (const term of reservedNames) reserve.run(term);
        db.exec(
          readFileSync(
            new URL("../server/migrations/005.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version=5;");
        db.exec(
          "INSERT INTO identities(id,username,created_at) VALUES ('w','pinereed',1),('r','greybird',1); INSERT INTO posts(id,author,title,body,type,created_at,anonymous) VALUES ('p','w','A discussion','Notes','Question',2,1); INSERT INTO replies(id,post,author,body,created_at,anonymous) VALUES ('r1','p','w','One thought',3,1);",
        );
      });
    } finally {
      db.close();
    }
    run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("upgrades a v5 database with an anonymous discussion, preserving attributed rows and interactions on reopen", () =>
  withV5((file) => {
    for (let pass = 0; pass < 2; pass++) {
      const db = openDatabase(file);
      try {
        expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
        expect(
          db
            .prepare("SELECT author,anonymous FROM replies WHERE id='r1'")
            .get(),
        ).toEqual({ author: "w", anonymous: 1 });
        if (!pass)
          db.exec(
            "INSERT INTO reply_votes VALUES ('r','r1',1); INSERT INTO reply_reactions VALUES ('r','r1','👀')",
          );
        expect(
          db
            .prepare(
              "SELECT value FROM reply_votes WHERE identity_id='r' AND reply='r1'",
            )
            .get()?.value,
        ).toBe(1);
        expect(
          db
            .prepare(
              "SELECT emoji FROM reply_reactions WHERE identity_id='r' AND reply='r1'",
            )
            .get()?.emoji,
        ).toBe("👀");
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally {
        db.close();
      }
    }
  }));

it("rolls the entire v6 transaction back if an incompatible object exists without dropping its contents", () =>
  withV5((file) => {
    let db = new DatabaseSync(file);
    try {
      db.exec(
        "CREATE TABLE reply_reactions(note TEXT); INSERT INTO reply_reactions VALUES ('existing local record')",
      );
    } finally {
      db.close();
    }
    expect(() => openDatabase(file)).toThrow();
    db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(5);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name IN ('reply_votes','reply_votes_by_reply','clear_tombstoned_reply_interactions')",
          )
          .all(),
      ).toEqual([]);
      expect(db.prepare("SELECT note FROM reply_reactions").get()?.note).toBe(
        "existing local record",
      );
      expect(
        db.prepare("SELECT anonymous FROM replies WHERE id='r1'").get()
          ?.anonymous,
      ).toBe(1);
    } finally {
      db.close();
    }
  }));
