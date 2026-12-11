import { randomUUID } from "node:crypto";
import { openDatabase } from "../../server/db.ts";

// An intake exercise, not a moderator role. Only the fixture owner gets the DB
// and the read capability. No constructor accepts a database, path or principal.
export const reportsPerPage = 24;
type Page = {
  state: "page";
  cases: { reference: string; reportsInPage: "one" | "multiple" }[];
  more: boolean;
};
type Unavailable = { state: "denied" | "refresh" };

export function createSyntheticDiscussionTriage() {
  const db = openDatabase(":memory:");
  const readGrant = Symbol("synthetic discussion intake");
  let enabled = true;
  let stamp: string | undefined;
  let after: bigint | undefined;
  const current = new Set<string>();

  // SQLite sees the target only to group this bounded window. No target ID,
  // reporter, writer, reason, body or timestamp is projected into Node.
  function preparePage(continuation: boolean) {
    const stmt = db.prepare(`
      WITH batch AS MATERIALIZED (
        SELECT rowid AS slot, post FROM main.reports
        ${continuation ? "WHERE rowid > ?" : ""}
        ORDER BY rowid ASC LIMIT ${reportsPerPage}
      )
      SELECT MAX(slot) AS last_slot, count(*) > 1 AS multiple
      FROM batch GROUP BY post ORDER BY MIN(slot) ASC`);
    stmt.setReadBigInts(true);
    return stmt;
  }
  const first = preparePage(false);
  const next = preparePage(true);
  const remaining = db.prepare(
    "SELECT 1 FROM main.reports WHERE rowid > ? LIMIT 1",
  );
  const changes = db.prepare("SELECT total_changes() AS n");
  changes.setReadBigInts(true);
  const schema = db.prepare("PRAGMA main.schema_version");
  schema.setReadBigInts(true);

  function invalidate() {
    current.clear();
    after = undefined;
    stamp = undefined;
  }
  function permitted(scope: unknown) {
    return enabled && db.isOpen && scope === readGrant;
  }
  function revision() {
    // This private in-memory DB has exactly one owning connection. Never expose
    // uncommitted rows. DML (even rolled back) or VACUUM invalidates the pass.
    if (db.isTransaction) return undefined;
    return `${changes.get()!.n}:${schema.get()!.schema_version}`;
  }
  function page(scope: unknown, restart: boolean): Page | Unavailable {
    if (!permitted(scope)) return { state: "denied" };
    if (restart) invalidate();
    const revisionNow = revision();
    if (revisionNow === undefined || (!restart && stamp !== revisionNow)) {
      invalidate();
      return { state: "refresh" };
    }
    stamp = revisionNow;
    current.clear();
    const groups = restart
      ? first.all()
      : after === undefined
        ? []
        : next.all(after);
    const cases: Page["cases"] = [];
    for (const group of groups) {
      const end = group.last_slot as bigint;
      if (after === undefined || end > after) after = end;
      const reference = randomUUID();
      current.add(reference);
      cases.push({
        reference,
        reportsInPage: group.multiple === 1n ? "multiple" : "one",
      });
    }
    return {
      state: "page",
      cases,
      more: after !== undefined && !!remaining.get(after),
    };
  }
  function recheck(scope: unknown, reference: unknown) {
    if (!permitted(scope)) return { state: "denied" } as const;
    const revisionNow = revision();
    if (stamp === undefined || stamp !== revisionNow) {
      invalidate();
      return { state: "refresh" } as const;
    }
    // A reference from a previous page, another fixture, a deleted case, or a
    // caller-provided target ID is never a route to a report or its subjects.
    return {
      state:
        typeof reference === "string" && current.has(reference)
          ? "on-current-page"
          : "unavailable",
    } as const;
  }
  function revoke() {
    enabled = false;
    invalidate();
  }
  return {
    owner: {
      db,
      readGrant,
      revoke,
      close() {
        revoke();
        if (db.isOpen) db.close();
      },
    },
    reader: Object.freeze({
      first: (scope: unknown) => page(scope, true),
      next: (scope: unknown) => page(scope, false),
      recheck,
    }),
  };
}
