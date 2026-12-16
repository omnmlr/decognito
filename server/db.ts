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

const privateMemory = new WeakSet<DatabaseSync>();
export const isPrivateMemoryDatabase = (db: DatabaseSync) =>
  privateMemory.has(db);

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
      if (typeof version !== "number" || version < 0 || version > 9)
        throw new Error("Unsupported database schema");
      if (version > 0 && version < 4) {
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
      }
      if (version < 4) {
        // Append shared reservations without releasing any older database-only terms.
        const reserve = db.prepare(
          "INSERT INTO reserved_username_terms(term) VALUES (?) ON CONFLICT(term) DO NOTHING",
        );
        for (const term of reservedNames) reserve.run(term);
        db.exec("PRAGMA user_version = 4;");
      }
      if (version < 5) {
        db.exec(
          readFileSync(
            new URL("./migrations/005.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version = 5;");
      }
      if (version < 6) {
        db.exec(
          readFileSync(
            new URL("./migrations/006.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version = 6;");
      }
      if (version < 7) {
        db.exec(
          readFileSync(
            new URL("./migrations/007.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version = 7;");
      }
      if (version < 8) {
        db.exec(
          readFileSync(
            new URL("./migrations/008.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version = 8;");
      }
      if (version < 9) {
        db.exec(
          readFileSync(
            new URL("./migrations/009.sql", import.meta.url),
            "utf8",
          ),
        );
        db.exec("PRAGMA user_version = 9;");
      }
    });
    db.prepare("DELETE FROM post_requests WHERE expires_at <= ?").run(
      Date.now(),
    );
    db.prepare("DELETE FROM reply_requests WHERE expires_at <= ?").run(
      Date.now(),
    );
    if (path === ":memory:") privateMemory.add(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function transaction<T>(
  db: DatabaseSync,
  operation: () => T,
  mode: "write" | "read" = "write",
): T {
  // A read snapshot should not reserve the single SQLite writer.
  db.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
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
