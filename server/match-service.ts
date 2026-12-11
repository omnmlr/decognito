import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context } from "hono";
import { z } from "zod";
import { slug } from "../src/contracts.ts";
import { sessions } from "./auth.ts";
import { transaction } from "./db.ts";

// Internal candidate, not installed in the application. A fresh service has no
// participants. A route must not substitute a submitted identity for session.read.
const choice = z
  .strictObject({
    mode: z.enum(["shared", "anywhere"]),
    topics: z.array(slug).max(24),
  })
  .refine(
    ({ mode, topics }) =>
      (mode !== "shared" || topics.length > 0) &&
      new Set(topics).size === topics.length,
  );

type Participant = {
  identity: string;
  session: string;
  ticket: string;
  until: number;
  mode: "shared" | "anywhere" | null;
  topics: Set<string>;
  peer?: Participant;
  introduction: boolean;
  conversation: boolean;
};

export type MatchState =
  | { state: "unavailable" | "idle" }
  | { state: "ready" | "waiting" | "both-consented"; ticket: string }
  | { state: "offered" | "introduced"; ticket: string; acceptedByYou: boolean };

type Options = {
  secure: boolean;
  now: () => number;
  capacity: number;
  ticketLifetimeMs: number;
  ordering: "fifo" | "shared-overlap";
};

// No account table is duplicated; no queue, decision or match history is
// written to SQLite. Limits and the comparison arm are supplied by the caller.
export function createMatchService(db: DatabaseSync, options: Options) {
  const { capacity, ticketLifetimeMs, ordering } = options;
  if (
    !Number.isSafeInteger(capacity) ||
    capacity < 2 ||
    capacity > 256 ||
    !Number.isSafeInteger(ticketLifetimeMs) ||
    ticketLifetimeMs <= 0 ||
    !["fifo", "shared-overlap"].includes(ordering)
  )
    throw new RangeError("Invalid match candidate configuration");

  const entries = new Map<string, Participant>();
  const validChannel = db.prepare("SELECT 1 FROM channels WHERE slug = ?");
  const validActor =
    db.prepare(`SELECT 1 FROM sessions s JOIN identities i ON i.id=s.identity_id
    WHERE s.id=? AND s.identity_id=? AND s.expires_at>? AND i.deleted_at IS NULL`);
  const blocked = db.prepare(`SELECT 1 FROM blocks WHERE owner=? AND target=?
    UNION ALL SELECT 1 FROM blocks WHERE owner=? AND target=? LIMIT 1`);

  let timestamp = 0;
  function time() {
    const n = options.now();
    if (
      !Number.isSafeInteger(n) ||
      n < 0 ||
      n > Number.MAX_SAFE_INTEGER - ticketLifetimeMs
    )
      throw new RangeError("Invalid match candidate clock");
    return (timestamp = Math.max(timestamp, n));
  }
  const auth = sessions(db, options.secure, () => timestamp);

  function discard(p: Participant) {
    entries.delete(p.identity);
    if (p.peer) {
      entries.delete(p.peer.identity);
      delete p.peer.peer;
      delete p.peer;
    }
  }
  function sweep(at: number) {
    for (const p of entries.values()) {
      if (
        p.until <= at ||
        !validActor.get(p.session, p.identity, at) ||
        (p.peer &&
          blocked.get(p.identity, p.peer.identity, p.peer.identity, p.identity))
      )
        discard(p);
    }
  }
  function inspect(p: Participant | undefined): MatchState {
    if (!p) return { state: "idle" };
    const ticket = p.ticket,
      other = p.peer;
    if (p.mode === null) return { state: "ready", ticket };
    if (!other) return { state: "waiting", ticket };
    if (!p.introduction || !other.introduction)
      return { state: "offered", ticket, acceptedByYou: p.introduction };
    if (!p.conversation || !other.conversation)
      return { state: "introduced", ticket, acceptedByYou: p.conversation };
    return { state: "both-consented", ticket };
  }

  // Phase changes use the current identity, originating session, and this
  // participant's ticket. A candidate that ends is never automatically requeued.
  function asOwner(
    c: Context,
    operation: (
      id: string,
      session: string,
      own: Participant | undefined,
      at: number,
    ) => MatchState,
  ): MatchState {
    const at = time();
    return transaction(
      db,
      () => {
        const viewer = auth.read(c);
        if (!viewer) return { state: "unavailable" };
        sweep(at);
        const existing = entries.get(viewer.id);
        if (existing && existing.session !== viewer.session)
          return { state: "unavailable" };
        return operation(viewer.id, viewer.session, existing, at);
      },
      "read",
    );
  }
  function select(p: Participant) {
    let best: Participant | undefined,
      bestScore = -1;
    for (const q of entries.values()) {
      if (q.identity === p.identity || q.mode === null || q.peer) continue;
      let common = 0;
      for (const topic of p.topics) if (q.topics.has(topic)) common++;
      if ((p.mode === "shared" || q.mode === "shared") && !common) continue;
      if (blocked.get(p.identity, q.identity, q.identity, p.identity)) continue;
      const score = ordering === "shared-overlap" ? common : 0;
      if (score > bestScore) {
        best = q;
        bestScore = score;
      }
      if (ordering === "fifo") break;
    }
    return best;
  }
  return {
    // Only an explicit preparation requests an inert ticket. Old join requests
    // cannot re-enroll anyone after leave, expiry, a block, or process restart.
    prepare(c: Context): MatchState {
      return asOwner(c, (identity, session, own, at) => {
        if (own) return inspect(own);
        if (entries.size >= capacity) return { state: "unavailable" };
        const p: Participant = {
          identity,
          session,
          ticket: randomUUID(),
          until: at + ticketLifetimeMs,
          mode: null,
          topics: new Set(),
          introduction: false,
          conversation: false,
        };
        entries.set(identity, p);
        return inspect(p);
      });
    },
    join(c: Context, ticket: string, raw: unknown): MatchState {
      return asOwner(c, (_identity, _session, p) => {
        if (!p || p.ticket !== ticket) return { state: "unavailable" };
        if (
          !raw ||
          typeof raw !== "object" ||
          !("topics" in raw) ||
          !Array.isArray(raw.topics) ||
          raw.topics.length > 24
        )
          return { state: "unavailable" };
        const result = choice.safeParse(raw);
        if (
          !result.success ||
          !result.data.topics.every((t) => validChannel.get(t))
        )
          return { state: "unavailable" };
        // A duplicate cannot widen the first accepted choice or renew its lifetime.
        if (p.mode !== null) return inspect(p);
        const requested = {
          ...p,
          mode: result.data.mode,
          topics: new Set(result.data.topics),
        };
        const q = select(requested);
        p.mode = requested.mode;
        p.topics = requested.topics;
        // FIFO measures explicit entry, not when an inert ticket was prepared.
        entries.delete(p.identity);
        entries.set(p.identity, p);
        if (q) {
          p.peer = q;
          q.peer = p;
          p.topics.clear();
          q.topics.clear();
        }
        return inspect(p);
      });
    },
    status(c: Context) {
      return asOwner(c, (_id, _session, own) => inspect(own));
    },
    accept(c: Context, ticket: string, stage: unknown) {
      return asOwner(c, (_id, _session, p) => {
        if (
          !p ||
          p.ticket !== ticket ||
          !p.peer ||
          (stage !== "introduction" && stage !== "conversation")
        )
          return { state: "unavailable" };
        if (stage === "introduction") p.introduction = true;
        else {
          if (!p.introduction || !p.peer.introduction)
            return { state: "unavailable" };
          p.conversation = true;
        }
        return inspect(p);
      });
    },
    leave(c: Context, ticket: string) {
      return asOwner(c, (_id, _session, p) => {
        if (!p || p.ticket !== ticket) return { state: "unavailable" };
        discard(p);
        return { state: "idle" };
      });
    },
    // A future host must call these on successful block/account lifecycle
    // changes, including a block that is removed again before either next poll.
    afterBlock(a: string, b: string) {
      const p = entries.get(a);
      if (p?.peer?.identity === b) discard(p);
    },
    afterIdentityExit(id: string) {
      const p = entries.get(id);
      if (p) discard(p);
    },
    sweep() {
      const at = time();
      transaction(db, () => sweep(at), "read");
    },
  };
}
