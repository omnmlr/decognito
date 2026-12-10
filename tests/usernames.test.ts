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

it.each([1, 2])(
  "preflights version %i without changing incompatible identities and preserves retired reservations",
  (version) => {
    const dir = mkdtempSync(join(tmpdir(), "decognito-migration-"));
    const file = join(dir, "migration.sqlite");
    try {
      const old = new DatabaseSync(file);
      old.exec(
        readFileSync(
          new URL("../server/migrations/001.sql", import.meta.url),
          "utf8",
        ),
      );
      if (version === 2)
        old.exec(
          readFileSync(
            new URL("../server/migrations/002.sql", import.meta.url),
            "utf8",
          ),
        );
      old.exec(`PRAGMA user_version=${version}`);
      old.exec(
        "INSERT INTO identities(id,username,created_at) VALUES('legacy','old_name',1),('kept','valid-name',1)",
      );
      old.close();
      expect(() => openDatabase(file)).toThrow(
        /1 active identities need private review/,
      );
      const unchanged = new DatabaseSync(file);
      expect(unchanged.prepare("PRAGMA user_version").get()?.user_version).toBe(
        version,
      );
      expect(
        unchanged
          .prepare(
            "SELECT username,deleted_at FROM identities WHERE id='legacy'",
          )
          .get(),
      ).toEqual({ username: "old_name", deleted_at: null });
      // Independently model a database whose old name was already retired.
      unchanged.exec("UPDATE identities SET deleted_at=2 WHERE id='legacy'");
      unchanged.close();
      const upgraded = openDatabase(file);
      try {
        expect(
          upgraded.prepare("PRAGMA user_version").get()?.user_version,
        ).toBe(3);
        expect(
          upgraded
            .prepare(
              "SELECT username,deleted_at FROM identities WHERE id='legacy'",
            )
            .get(),
        ).toEqual({ username: "old_name", deleted_at: 2 });
        expect(
          upgraded
            .prepare("SELECT username FROM identities WHERE id='kept'")
            .get()?.username,
        ).toBe("valid-name");
        expect(() =>
          upgraded.exec(
            "INSERT OR REPLACE INTO identities(id,username,created_at) VALUES('other','old_name',3)",
          ),
        ).toThrow();
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
