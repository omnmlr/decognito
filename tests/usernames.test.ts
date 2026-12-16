import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openDatabase } from "../server/db.ts";
import { reservedNames, usernameIssue } from "../src/usernames.ts";

it("enforces the same namespace for registration and direct SQLite writes", () => {
  const db = openDatabase(":memory:");
  try {
    const add = (name: string) =>
      db
        .prepare(
          "INSERT INTO identities(id, username, created_at) VALUES(?,?,0)",
        )
        .run(randomUUID(), name);
    for (const name of [
      "123",
      "a-1",
      "9-jay-7",
      "a".repeat(24),
      "modest",
      "stafford",
    ]) {
      expect(usernameIssue(name)).toBeUndefined();
      add(name);
    }
    for (const name of [
      "ab",
      "a".repeat(25),
      "-abc",
      "abc-",
      "a--b",
      "9_2",
      "@name",
      "name ",
      "Kay",
      "cat\u0000dog",
      "ad-min",
      "7-admin22-team",
      "de-cognito-news",
      ...reservedNames,
    ]) {
      expect(usernameIssue(name), name).toBeTruthy();
      expect(() => add(name), name).toThrow();
    }
    expect(usernameIssue("Ab9")).toBeUndefined();
    expect(() => add("Ab9")).toThrow();
    expect(() =>
      db.exec("UPDATE identities SET username='1234' WHERE username='123'"),
    ).toThrow();
    expect(() =>
      db.exec("UPDATE identities SET username='A-1' WHERE username='a-1'"),
    ).toThrow();
    expect(() =>
      db.exec("DELETE FROM identities WHERE username='123'"),
    ).toThrow();
    db.exec("UPDATE identities SET deleted_at=9 WHERE username='123'");
    expect(() =>
      db.exec("UPDATE identities SET deleted_at=NULL WHERE username='123'"),
    ).toThrow();
    expect(() =>
      db.exec(
        "INSERT OR REPLACE INTO identities(id, username, created_at) VALUES('new','123',0)",
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});

function withFile(run: (file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "decognito-migration-"));
  try {
    run(join(dir, "local.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withDb<T>(db: DatabaseSync, run: (db: DatabaseSync) => T): T {
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function seedLegacy(
  file: string,
  version: number,
  seed: (db: DatabaseSync) => void,
) {
  withDb(new DatabaseSync(file), (db) => {
    for (let n = 1; n <= version; n++) {
      const name = String(n).padStart(3, "0");
      db.exec(
        readFileSync(
          new URL("../server/migrations/" + name + ".sql", import.meta.url),
          "utf8",
        ),
      );
    }
    if (version === 3) {
      const insert = db.prepare(
        "INSERT INTO reserved_username_terms(term) VALUES (?)",
      );
      for (const term of reservedNames) {
        if (term !== "nobody") insert.run(term);
      }
      insert.run("historicterm"); // An older reservation must never be discarded.
    }
    db.exec("PRAGMA user_version = " + version);
    seed(db);
  });
}

const versionOf = (db: DatabaseSync) =>
  db.prepare("PRAGMA user_version").get()?.user_version;
const names = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT id, username, created_at, deleted_at FROM identities ORDER BY id",
    )
    .all();
const terms = (db: DatabaseSync) =>
  db
    .prepare("SELECT term FROM reserved_username_terms ORDER BY term")
    .all()
    .map((row) => row.term);
const record = (db: DatabaseSync) => ({
  version: versionOf(db),
  identities: names(db),
  schema: db
    .prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name")
    .all(),
  reservations: db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='reserved_username_terms'")
    .get()
    ? terms(db)
    : [],
});

it("initializes and reopens a file with the shared reservation but no placeholder identity", () => {
  withFile((file) => {
    for (let open = 0; open < 2; open++) {
      withDb(openDatabase(file), (db) => {
        expect(versionOf(db)).toBe(9);
        expect(terms(db)).toEqual([...reservedNames].sort());
        expect(() =>
          db.exec(
            "INSERT INTO identities(id,username,created_at) VALUES('new','nobody',0)",
          ),
        ).toThrow(/reserved username/);
        expect(names(db)).toEqual([]);
      });
    }
  });
});

it.each([1, 2, 3])(
  "stops a v%i upgrade on active conflicts without changing logical schema, reservations or identities",
  (version) => {
    withFile((file) => {
      seedLegacy(file, version, (db) => {
        const insert = db.prepare(
          "INSERT INTO identities(id,username,created_at) VALUES (?,?,1)",
        );
        insert.run("a", "nobody");
        insert.run("b", version === 3 ? "no-body" : "old_name");
        insert.run("c", "valid-name");
      });
      const before = withDb(new DatabaseSync(file, { readOnly: true }), record);
      expect(() => withDb(openDatabase(file), versionOf)).toThrow(
        new Error(
          "Username migration stopped: 2 active identities need private review. Run scripts/check-usernames.ts on this database locally. No identities were changed.",
        ),
      );
      if (version === 3) {
        const check = spawnSync(
          process.execPath,
          ["scripts/check-usernames.ts", file],
          { encoding: "utf8" },
        );
        expect(check.status).toBe(1);
        expect(check.stdout.trim().split("\n").sort()).toEqual([
          '"no-body"',
          '"nobody"',
          "2 incompatible active identities",
        ]);
      }
      expect(
        withDb(new DatabaseSync(file, { readOnly: true }), record),
      ).toEqual(before);
    });
  },
);

it.each([1, 2, 3])(
  "upgrades and reopens v%i without losing live identities, retired identities or historical terms",
  (version) => {
    withFile((file) => {
      seedLegacy(file, version, (db) => {
        db.exec(
          "INSERT INTO identities(id,username,created_at,deleted_at) VALUES('live','valid-name',1,NULL),('gone','nobody',1,2),('old','once-held',0,1)",
        );
        if (version < 3)
          db.exec(
            "INSERT INTO identities(id,username,created_at,deleted_at) VALUES('pre-policy','old_name',1,2)",
          );
      });
      const original = withDb(
        new DatabaseSync(file, { readOnly: true }),
        names,
      );
      for (let open = 0; open < 2; open++) {
        withDb(openDatabase(file), (db) => {
          expect(versionOf(db)).toBe(9);
          expect(terms(db)).toEqual(
            [
              ...reservedNames,
              ...(version === 3 ? ["historicterm"] : []),
            ].sort(),
          );
          const add = db.prepare(
            "INSERT OR REPLACE INTO identities(id,username,created_at) VALUES(?,?,3)",
          );
          expect(() => add.run("other", "nobody-2")).toThrow(
            /reserved username/,
          );
          expect(() => add.run("other", "once-held")).toThrow(
            /identity already reserved/,
          );
          expect(() => add.run("live", "different-name")).toThrow(
            /identity already reserved/,
          );
          expect(names(db)).toEqual(original);
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
          expect(
            db.prepare("PRAGMA integrity_check").get()?.integrity_check,
          ).toBe("ok");
        });
      }
    });
  },
);

it("upgrades v3 when nobody was already reserved by a newer frontend build", () => {
  withFile((file) => {
    seedLegacy(file, 3, (db) =>
      db.exec("INSERT INTO reserved_username_terms(term) VALUES('nobody')"),
    );
    const original = withDb(new DatabaseSync(file, { readOnly: true }), terms);
    withDb(openDatabase(file), (db) => {
      expect(versionOf(db)).toBe(9);
      expect(terms(db)).toEqual(original);
      expect(names(db)).toEqual([]);
    });
  });
});

it("rolls back all earlier reservations if a later term cannot be inserted", () => {
  withFile((file) => {
    seedLegacy(file, 3, (db) => {
      // Model an incomplete legacy list and a failing write only on this synthetic fixture.
      db.exec(
        "DELETE FROM reserved_username_terms WHERE term IN ('abuse','admin'); CREATE TRIGGER refuse_term BEFORE INSERT ON reserved_username_terms WHEN NEW.term='nobody' BEGIN SELECT RAISE(ABORT, 'test write failure'); END;",
      );
    });
    const before = withDb(new DatabaseSync(file, { readOnly: true }), record);
    expect(() => withDb(openDatabase(file), versionOf)).toThrow(
      /test write failure/,
    );
    expect(withDb(new DatabaseSync(file, { readOnly: true }), record)).toEqual(
      before,
    );
  });
});

it("leaves a database written by a newer version alone", () => {
  withFile((file) => {
    withDb(new DatabaseSync(file), (db) => db.exec("PRAGMA user_version = 10"));
    expect(() => withDb(openDatabase(file), versionOf)).toThrow(
      /Unsupported database schema/,
    );
    expect(withDb(new DatabaseSync(file, { readOnly: true }), versionOf)).toBe(
      10,
    );
  });
});
