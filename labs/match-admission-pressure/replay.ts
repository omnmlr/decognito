// Synthetic schedule only. Pairing and both consent transitions run in the real
// unmounted service. No input path, listener, user data or observer endpoint.
import assert from "node:assert/strict";
import { Context } from "hono";
import { sessions } from "../../server/auth.ts";
import { openDatabase } from "../../server/db.ts";
import { createMatchService } from "../../server/match-service.ts";
import { u } from "../recommendation-feedback/model.ts";

export const arms = {
  early: { advance: 15_000, ttl: 120_000 },
  fixed: { advance: 0, ttl: 105_000 },
  full: { advance: 0, ttl: 120_000 },
} as const;
export type Arm = keyof typeof arms;
type Decision = { delay: number; action: "yes" | "leave" | "silent" };
export type Visit = {
  join: number;
  choice: { mode: "shared" | "anywhere"; topics: string[] };
  introduction: Decision;
  conversation: Decision;
  withdrawal?: number;
};
export type World = { visits: Visit[]; blocks: [number, number][] };

const common = ["art", "music", "life"];
const rare = [
  "gaming",
  "food",
  "movies",
  "design",
  "health",
  "money",
  "science",
  "sports",
];
function rareOnly({ choice }: Visit) {
  return (
    choice.mode === "shared" &&
    choice.topics.length === 1 &&
    rare.includes(choice.topics[0]!)
  );
}

// Draw once per fictional person, never per arm or in order of service calls.
export function world(seed: number, width: number, slow: boolean): World {
  const blocks: World["blocks"] = [];
  const visits = Array.from({ length: 60 }, (_, i): Visit => {
    for (let j = 0; j < i; j++)
      if (u(seed, i, j, 60) < 0.01) blocks.push([i, j]);
    const draw = (salt: number) => u(seed, i, 0, salt);
    const decision = (salt: number, yes: number): Decision => {
      const d = draw(salt);
      return {
        delay: slow
          ? 8000 + Math.floor(draw(salt + 1) * 30_000)
          : 1000 + Math.floor(draw(salt + 1) * 5000),
        action: d < yes ? "yes" : d < (1 + yes) / 2 ? "leave" : "silent",
      };
    };
    const group = i % 10;
    const index = Math.floor(draw(61) * common.length);
    const frequent = common[index]!,
      niche = rare[Math.floor(draw(62) * rare.length)]!;
    const topics = [
      [niche],
      [niche],
      [frequent],
      [frequent],
      [frequent, niche],
      [frequent, niche],
      [frequent, niche],
      [frequent, common[(index + 1) % common.length]!],
      [],
      [frequent],
    ][group]!;
    return {
      join: arms.early.advance + Math.floor(draw(63) * width * 1000),
      choice: { mode: group < 8 ? "shared" : "anywhere", topics },
      introduction: decision(64, 0.8),
      conversation: decision(66, 0.6),
      ...(draw(68) < 0.15
        ? { withdrawal: 15_000 + Math.floor(draw(69) * 60_000) }
        : {}),
    };
  });
  return { visits, blocks };
}

type Stage = "ready" | "waiting" | "offered" | "introduced" | "both-consented";
type Actor = {
  context: Context;
  visit: Visit;
  ticket: string;
  stage: Stage;
  peer?: Actor;
};

export function replay({ visits, blocks }: World, capacity: number, arm: Arm) {
  const { advance, ttl } = arms[arm];
  const stats = {
    intentions: visits.length,
    refused: 0,
    offers: 0,
    introduced: 0,
    both: 0,
    expiredOffered: 0,
    expiredIntroduced: 0,
    withdrawn: 0,
    rare: visits.filter(rareOnly).length,
    rareRefused: 0,
    rareOffered: 0,
    rareIntroduced: 0,
    rareWaitMs: 0,
    inertMs: 0,
    waitingMs: 0,
    offeredMs: 0,
    introducedMs: 0,
    bothMs: 0,
  };
  const db = openDatabase(":memory:");
  try {
    let now = 0;
    const auth = sessions(db, true, () => now);
    const insert = db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES (?,?,?)",
    );
    const people = visits.map((visit, i): Actor => {
      insert.run(String(i), "synthetic" + i, now);
      const cookie = "__Host-decognito=" + auth.create(String(i));
      return {
        context: new Context(
          new Request("https://decognito.test", { headers: { cookie } }),
        ),
        visit,
        ticket: "",
        stage: "ready",
      };
    });
    const block = db.prepare("INSERT INTO blocks(owner,target) VALUES (?,?)");
    for (const [a, b] of blocks) block.run(String(a), String(b));
    db.exec("PRAGMA query_only=ON");
    const core = createMatchService(db, {
      secure: true,
      now: () => now,
      capacity,
      ticketLifetimeMs: ttl,
      ordering: "fifo",
    });

    const active = new Set<Actor>();
    // Equal-time cutoff first, then exits, approvals, preparation and join.
    // Insertion order breaks any remaining ties.
    const events: { at: number; order: number; run: () => void }[] = [];
    function schedule(at: number, order: number, run: () => void) {
      assert(at >= now);
      events.push({ at, order, run });
    }
    function close(actor: Actor, expired: boolean) {
      if (!active.has(actor)) return;
      if (!expired)
        assert.deepEqual(core.leave(actor.context, actor.ticket), {
          state: "idle",
        });
      for (const p of actor.peer ? [actor, actor.peer] : [actor]) {
        assert(active.delete(p));
        assert.deepEqual(core.status(p.context), { state: "idle" });
        if (!expired) stats.withdrawn++;
        else if (p.stage === "offered") stats.expiredOffered++;
        else if (p.stage === "introduced") stats.expiredIntroduced++;
      }
    }
    function decide(actor: Actor, stage: "introduction" | "conversation") {
      const { action, delay } = actor.visit[stage];
      if (action === "silent") return;
      schedule(now + delay, action === "leave" ? 1 : 2, () => {
        if (!active.has(actor)) return;
        if (action === "leave") return close(actor, false);
        const result = core.accept(actor.context, actor.ticket, stage);
        // First approval can change only the accepting owner's acknowledgement.
        if (result.state === actor.stage) {
          assert("acceptedByYou" in result && result.acceptedByYou);
          return;
        }
        const introducing = stage === "introduction";
        assert.equal(
          result.state,
          introducing ? "introduced" : "both-consented",
        );
        for (const p of [actor, actor.peer!]) {
          assert(active.has(p));
          const state = core.status(p.context);
          assert.deepEqual(state, {
            state: result.state,
            ticket: p.ticket,
            ...(introducing ? { acceptedByYou: false } : {}),
          });
          if (introducing) {
            p.stage = "introduced";
            stats.introduced++;
            if (rareOnly(p.visit)) {
              stats.rareIntroduced++;
              stats.rareWaitMs += now - p.visit.join;
            }
            decide(p, "conversation");
          } else {
            p.stage = "both-consented";
            stats.both++;
          }
        }
      });
    }
    function join(actor: Actor) {
      if (!active.has(actor)) return; // Denied preparations do not retry.
      const result = core.join(actor.context, actor.ticket, actor.visit.choice);
      if (result.state === "waiting") {
        actor.stage = "waiting";
        return;
      }
      assert.equal(result.state, "offered");
      // Only the evaluator controls these independent fictional sessions.
      // Find the newly offered waiter's own status; no peer ID in any response.
      const other = Array.from(active).find(
        (q) =>
          q.stage === "waiting" && core.status(q.context).state === "offered",
      );
      assert(other);
      actor.peer = other;
      other.peer = actor;
      for (const p of [actor, other]) {
        assert.deepEqual(core.status(p.context), {
          state: "offered",
          ticket: p.ticket,
          acceptedByYou: false,
        });
        p.stage = "offered";
        stats.offers++;
        if (rareOnly(p.visit)) stats.rareOffered++;
        decide(p, "introduction");
      }
    }

    for (const p of people) {
      schedule(p.visit.join - advance, 3, () => {
        const result = core.prepare(p.context);
        if (result.state === "unavailable") {
          assert.equal(active.size, capacity);
          assert.deepEqual(result, { state: "unavailable" });
          stats.refused++;
          if (rareOnly(p.visit)) stats.rareRefused++;
          return;
        }
        assert(result.state === "ready");
        p.ticket = result.ticket;
        active.add(p);
        assert(active.size <= capacity);
        schedule(now + ttl, 0, () => close(p, true));
      });
      schedule(p.visit.join, 4, () => join(p));
      if (p.visit.withdrawal !== undefined)
        schedule(p.visit.join + p.visit.withdrawal, 1, () => close(p, false));
    }
    while (events.length) {
      events.sort((a, b) => a.at - b.at || a.order - b.order);
      const event = events.shift()!;
      const elapsed = event.at - now;
      for (const p of active) {
        if (p.stage === "ready") stats.inertMs += elapsed;
        else if (p.stage === "waiting") stats.waitingMs += elapsed;
        else if (p.stage === "offered") stats.offeredMs += elapsed;
        else if (p.stage === "introduced") stats.introducedMs += elapsed;
        else stats.bothMs += elapsed;
      }
      now = event.at;
      event.run();
    }
    assert.equal(active.size, 0);
    // Common 120-s horizon from intended entry; refusals, exits and timeouts
    // receive the full penalty. This is not time physically spent in the queue.
    stats.rareWaitMs += (stats.rare - stats.rareIntroduced) * arms.full.ttl;
    return stats;
  } finally {
    db.close();
  }
}
