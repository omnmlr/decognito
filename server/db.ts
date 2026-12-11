import { reservedNames, usernameIssue } from "../src/usernames.ts";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

export function* incompatibleActiveUsernames(db: DatabaseSync) {
  for (const row of db
    .prepare("SELECT username FROM identities WHERE deleted_at IS NULL")
    .iterate()) {
    const name = String(row.username);
    if (name !== name.toLowerCase() || usernameIssue(name)) yield name;
  }
}

export function openDatabase(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 3000 });
  try {
    db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;",
    );
    transaction(db, () => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version !== 0 && version !== 1 && version !== 2 && version !== 3)
        throw new Error("Unsupported database schema");
      if (version === 1 || version === 2) {
        let incompatible = 0;
        for (const _name of incompatibleActiveUsernames(db)) incompatible++;
        if (incompatible)
          throw new Error(
            `Username migration stopped: ${incompatible} active identities need private review. Run scripts/check-usernames.ts on this database locally. No identities were changed.`,
          );
      }
      if (version === 0) {
        db.exec(
          readFileSync(
            new URL("./migrations/001.sql", import.meta.url),
            "utf8",
          ),
        );
      }
      if (version < 2) {
        db.exec(
          readFileSync(
            new URL("./migrations/002.sql", import.meta.url),
            "utf8",
          ),
        );
      }
      if (version < 3) {
        db.exec(
          readFileSync(
            new URL("./migrations/003.sql", import.meta.url),
            "utf8",
          ),
        );
        const reserve = db.prepare(
          "INSERT INTO reserved_username_terms(term) VALUES (?)",
        );
        for (const term of reservedNames) reserve.run(term);
        db.exec("PRAGMA user_version = 3;");
      }
    });
    db.prepare("DELETE FROM post_requests WHERE expires_at <= ?").run(
      Date.now(),
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function rows<T>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function row<T>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
