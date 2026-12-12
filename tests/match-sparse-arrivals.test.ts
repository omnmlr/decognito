import { readFileSync } from "node:fs";
import { Context } from "hono";
import { it, expect } from "vitest";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import { createMatchService } from "../server/match-service.ts";
import { report } from "../labs/match-sparse-arrivals/run.ts";
import {
  exclusionWindow,
  generate,
  key,
  lifetime,
  policies,
  replay,
  type Visit,
} from "../labs/match-sparse-arrivals/simulation.ts";

const visit = (id: number, at: number, ...topics: string[]): Visit => ({
  id,
  at,
  topics,
  stop: at + lifetime,
  mode: topics.length ? "shared" : "anywhere",
  avoid: false,
});

it("allows a single bypass only, even when another singleton would qualify", () => {
  const visits = [
    visit(1, 0, "music", "life"),
    visit(2, 1, "science"),
    visit(3, 2, "food"),
    visit(4, 3, "music", "science"),
    visit(5, 4, "life", "food"),
  ];
  const world = { visits, blocks: new Set<string>() };
  const peers = (arm: "one-bypass" | "fifo") =>
    replay(world, arm, false).map((r) => r.peer?.id);
  expect(peers("fifo")).toEqual([4, undefined, 5, 1, 3]);
  expect(peers("one-bypass")).toEqual([5, 4, undefined, 2, 1]);
});

it("can lose a whole pair by prioritizing a common singleton", () => {
  const visits = [
    visit(1, 0, "science", "food"),
    visit(2, 1, "music"),
    visit(3, 2, "food", "music"),
    visit(4, 3, "music"),
  ];
  const world = { visits, blocks: new Set<string>() };
  expect(replay(world, "fifo", false).filter((r) => r.peer)).toHaveLength(4);
  expect(replay(world, "one-bypass", false).filter((r) => r.peer)).toHaveLength(
    2,
  );
});

it.each(policies)(
  "respects withdrawal, deadline, blocks, explicit mode and exclusion cutoff under %s",
  (policy) => {
    const visits = [
      { ...visit(1, 0, "music"), stop: 10 },
      visit(2, 10, "music"),
      visit(3, 10 + lifetime, "music"),
      visit(4, 11 + lifetime),
      visit(5, 12 + lifetime),
      { ...visit(6, 13 + lifetime), avoid: true },
    ];
    const t = visits[5]!.at + exclusionWindow;
    visits.push(
      { ...visit(6, t - 3), stop: t - 1 },
      { ...visit(4, t - 2), stop: t - 1 },
      visit(6, t - 1),
      visit(4, t),
    );
    const rows = replay({ visits, blocks: new Set([key(5, 4)]) }, policy, true);
    expect(rows.map((r) => r.peer?.id)).toEqual([
      undefined,
      undefined,
      undefined,
      6,
      undefined,
      4,
      undefined,
      undefined,
      4,
      6,
    ]);
    expect(rows[0]!.wait).toBe(10);
    expect(rows[1]!.wait).toBe(lifetime);
    expect(rows.at(-1)!.repeat).toBe(true);
  },
);

it.each(["fifo", "shared-overlap"] as const)(
  "checks a complete %s trace against the unmounted service",
  (ordering) => {
    const world = generate(17011, "steady");
    const db = openDatabase(":memory:");
    try {
      let now = 0;
      const auth = sessions(db, true, () => now);
      const users = Array.from({ length: 120 }, (_, i) => {
        const id = String(i);
        db.prepare(
          "INSERT INTO identities(id,username,created_at) VALUES (?,?,?)",
        ).run(id, "test" + id, now);
        const cookie = "__Host-decognito=" + auth.create(id);
        return new Context(
          new Request("https://decognito.test", { headers: { cookie } }),
        );
      });
      for (const pair of world.blocks) {
        const [a, b] = pair.split(":");
        db.prepare("INSERT INTO blocks VALUES (?,?)").run(a!, b!);
      }
      db.exec("PRAGMA query_only=ON");
      const service = createMatchService(db, {
        now: () => now,
        capacity: 256,
        secure: true,
        ordering,
        ticketLifetimeMs: lifetime,
        matchOnlyExclusion: { capacity: 256, windowMs: exclusionWindow },
      });
      const tickets = new Map<Visit, string>();
      for (const { visit: v, peer } of replay(world, ordering, true)) {
        for (const [w, ticket] of [...tickets].sort(
          ([a], [b]) => a.stop - b.stop,
        )) {
          if (w.stop > v.at) break;
          now = w.stop;
          if (w.stop < w.at + lifetime) {
            expect(service.leave(users[w.id]!, ticket).state).toBe("idle");
          }
          tickets.delete(w);
        }
        now = v.at;
        const c = users[v.id]!;
        const ready = service.prepare(c);
        if (ready.state !== "ready") throw new Error("Expected a fresh ticket");
        const { mode, topics } = v;
        const result = service.join(c, ready.ticket, { mode, topics });
        if (!peer || !tickets.has(peer)) {
          expect(result.state).toBe("waiting");
          tickets.set(v, ready.ticket);
          continue;
        }
        expect(result.state).toBe("offered");
        const other = users[peer.id]!;
        const offered = service.status(other);
        expect(offered.state).toBe("offered");
        expect(Object.keys(offered).sort()).toEqual([
          "acceptedByYou",
          "state",
          "ticket",
        ]);
        if (v.avoid || peer.avoid) {
          const receipt = v.avoid
            ? service.excludeCurrentMatch(c, ready.ticket)
            : service.excludeCurrentMatch(other, tickets.get(peer)!);
          expect(receipt).toEqual({ exclusion: "recorded" });
        } else {
          expect(service.leave(c, ready.ticket).state).toBe("idle");
        }
        expect(service.status(other)).toEqual({ state: "idle" });
        tickets.delete(peer);
      }
    } finally {
      db.close();
    }
  },
);

it("rebuilds the aggregate reference byte for byte", { timeout: 30000 }, () => {
  expect(report()).toBe(
    readFileSync(
      new URL("../labs/match-sparse-arrivals/reference.tsv", import.meta.url),
      "utf8",
    ),
  );
});
