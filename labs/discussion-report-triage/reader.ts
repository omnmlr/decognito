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

function createIntake(trackSyntheticEvidence: boolean) {
  const db = openDatabase(":memory:");
  const readGrant = Symbol("synthetic discussion intake");
  let enabled = true;
  let stamp: string | undefined;
  let after: bigint | undefined;
  const current = new Map<string, bigint | undefined>();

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
      current.set(reference, trackSyntheticEvidence ? end : undefined);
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
  // Never exported as part of the intake or reviewer interface. The row ordinal
  // only survives this one current page in the separate synthetic exercise.
  function resolve(reference: unknown) {
    if (
      recheck(readGrant, reference).state !== "on-current-page" ||
      typeof reference !== "string"
    )
      return undefined;
    return current.get(reference);
  }
  return {
    resolve,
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

export function createSyntheticDiscussionTriage() {
  const { owner, reader } = createIntake(false);
  return { owner, reader };
}

// Closed examples only. These are deliberately hand-authored *synthetic*
// discussions, not a classifier, redactor, or rule for actual reports.
const exercises = [
  {
    body: "Synthetic exercise A. I'll send the item after I receive a voucher. End of exercise.",
    excerpt: "I'll send the item after I receive a voucher.",
  },
  {
    body: "Synthetic exercise B. Please repost the same link each hour. End of exercise.",
    excerpt: "Please repost the same link each hour.",
  },
] as const;
const grantLifetimeMs = 60_000; // An exercise bound, not a staff-access policy.
type Permit = {
  reference: string;
  grant: symbol;
  openedAt: number;
  action: symbol | undefined;
};
const unavailable = () => ({ state: "unavailable" }) as const;

/**
 * A new synthetic fixture, never a bridge into an existing/live database.
 * Issuer and reviewer are separate object capabilities; neither authenticates
 * a staff member, attests human presence, or authorizes enforcement.
 */
export function createSyntheticCaseEvidence() {
  const intake = createIntake(true);
  let active: Permit | undefined;
  function revoke() {
    active = undefined;
  }
  function authorized(reference: unknown, grant: unknown) {
    if (!active || active.reference !== reference || active.grant !== grant)
      return undefined;
    const elapsed = performance.now() - active.openedAt;
    if (!(elapsed >= 0 && elapsed < grantLifetimeMs)) {
      revoke();
      return undefined;
    }
    const slot = intake.resolve(reference);
    if (slot === undefined) revoke();
    return slot;
  }
  return {
    owner: {
      ...intake.owner,
      revoke() {
        revoke();
        intake.owner.revoke();
      },
      close() {
        revoke();
        intake.owner.close();
      },
    },
    reader: intake.reader,
    issuer: Object.freeze({
      issue(reference: unknown) {
        // Deliberately at most one unconsumed case grant per exercise.
        revoke();
        if (
          typeof reference !== "string" ||
          intake.resolve(reference) === undefined
        )
          return unavailable();
        const grant = Symbol();
        active = {
          reference,
          grant,
          openedAt: performance.now(),
          action: undefined,
        };
        return { state: "issued", grant } as const;
      },
      revoke,
    }),
    reviewer: Object.freeze({
      request(reference: unknown, grant: unknown) {
        if (authorized(reference, grant) === undefined || !active)
          return unavailable();
        const action = Symbol();
        active.action = action;
        return { state: "confirmation-required", action } as const;
      },
      confirm(reference: unknown, grant: unknown, action: unknown) {
        if (!active || typeof action !== "symbol" || active.action !== action)
          return unavailable();
        const slot = authorized(reference, grant);
        if (slot === undefined) return unavailable();
        // From here through projection there is no await, user callback, or
        // second connection in this fresh private fixture. Consume on unknown
        // content too. A grant or intake reference alone never gets this far.
        revoke();
        const exhibit = intake.owner.db
          .prepare(
            "SELECT CASE p.body WHEN ? THEN 1 WHEN ? THEN 2 END AS exhibit FROM main.reports r JOIN main.posts p ON p.id=r.post WHERE r.rowid=?",
          )
          .get(exercises[0].body, exercises[1].body, slot)?.exhibit;
        if (exhibit !== 1 && exhibit !== 2) return unavailable();
        return {
          state: "opened",
          exhibit: {
            source: "synthetic discussion excerpt",
            excerpt: exercises[exhibit - 1]!.excerpt,
          },
        } as const;
      },
    }),
  };
}
