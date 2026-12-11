import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isPrivateMemoryDatabase } from "./db.ts";

type Owner = { id: string; session: string };
type Window = {
  owner: string;
  session: string;
  ids: string[];
  // One random handle for every ordinal at creation, irrespective of which pages are ever read.
  // This avoids storing any record of pagination behavior, even in the ephemeral window.
  tokens: Buffer;
  started: number;
  wallEnd: number;
  timer: NodeJS.Timeout;
};

const tokenBytes = 16;
const ttl = 60_000,
  maximum = 8;
const stores = new WeakMap<DatabaseSync, ReturnType<typeof createWindows>>();

// Exact unshared ":memory:" opened by this app only. File-backed, temporary-file, and named/shared URI
// databases never get the route: transaction hooks on this connection cannot observe other writers.
export function privateOpportunityWindows(db: DatabaseSync) {
  if (!isPrivateMemoryDatabase(db)) return;
  let store = stores.get(db);
  if (!store) {
    store = createWindows(db);
    stores.set(db, store);
  }
  return store;
}

function createWindows(db: DatabaseSync) {
  const bySession = new Map<string, Window>();

  function reset(session: string) {
    const w = bySession.get(session);
    if (w) {
      clearTimeout(w.timer);
      bySession.delete(session);
      w.tokens.fill(0);
      w.ids.length = 0;
    }
  }
  function live(w: Window) {
    if (bySession.get(w.session) !== w) return false;
    if (Date.now() >= w.wallEnd || performance.now() - w.started >= ttl) {
      reset(w.session);
      return false;
    }
    return true;
  }

  // Only the opted-in synthetic DB receives these TEMP schema hooks. No stored identifiers
  // or new rows in either schema. Rolling back a write can conservatively end a window.
  db.function("discard_opportunity_window", (kind, key) => {
    if (typeof key !== "string") return null;
    for (const w of bySession.values()) {
      if ((kind === "session" ? w.session : w.owner) === key) reset(w.session);
    }
    return null;
  });
  for (const [table, scope, column, writes] of [
    ["identities", "owner", "id", ["UPDATE", "DELETE"]],
    ["sessions", "session", "id", ["UPDATE", "DELETE"]],
    [
      "channel_settings",
      "owner",
      "identity_id",
      ["INSERT", "UPDATE", "DELETE"],
    ],
    ["post_settings", "owner", "identity_id", ["INSERT", "UPDATE", "DELETE"]],
    [
      "hidden_profile_scores",
      "owner",
      "identity_id",
      ["INSERT", "UPDATE", "DELETE"],
    ],
    // Inbound blocks are enforced by current read visibility. Do not signal an unrelated inbound block.
    ["blocks", "owner", "owner", ["INSERT", "UPDATE", "DELETE"]],
  ] as const) {
    for (const write of writes) {
      const refs =
        write === "UPDATE"
          ? ["OLD", "NEW"]
          : [write === "DELETE" ? "OLD" : "NEW"];
      db.exec(`CREATE TEMP TRIGGER expire_opportunity_${table}_${write} AFTER ${write} ON main.${table} BEGIN
        ${refs.map((ref) => `SELECT discard_opportunity_window('${scope}', ${ref}.${column});`).join(" ")}
        END;`);
    }
  }

  return {
    reset,
    live,
    open(viewer: Owner, ids: string[]) {
      for (const w of bySession.values()) live(w);
      if (bySession.size >= maximum) return;
      const session = viewer.session;
      const w: Window = {
        owner: viewer.id,
        session,
        ids,
        tokens: randomBytes(ids.length * tokenBytes),
        started: performance.now(),
        wallEnd: Date.now() + ttl,
        timer: setTimeout(() => {
          if (bySession.get(session) === w) reset(session);
        }, ttl).unref(),
      };
      bySession.set(session, w);
      return w;
    },
    lookup(viewer: Owner, cursor: string) {
      const window = bySession.get(viewer.session);
      if (!window || window.owner !== viewer.id || !live(window)) return;
      const token = Buffer.from(cursor, "hex");
      for (
        let at = window.tokens.indexOf(token);
        at !== -1;
        at = window.tokens.indexOf(token, at + 1)
      ) {
        if (at % tokenBytes === 0) return { window, from: at / tokenBytes };
      }
    },
    after(w: Window, from: number | undefined) {
      return from === undefined
        ? null
        : w.tokens.toString("hex", from * tokenBytes, (from + 1) * tokenBytes);
    },
  };
}
