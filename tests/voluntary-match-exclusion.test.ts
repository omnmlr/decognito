import { Hono, type Context } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import {
  createMatchService,
  type MatchState,
} from "../server/match-service.ts";
import { channels, people, person } from "../server/social.ts";

const start = Date.UTC(2026, 11, 11),
  origin = "https://decognito.test";
const ids = ["alder", "birch", "cedar", "dogwood"] as const;
type Id = (typeof ids)[number];
type Options = Parameters<typeof createMatchService>[1];
const confirmed = { exclusion: "recorded" },
  unconfirmed = { exclusion: "not-confirmed" };
const idle = { state: "idle" },
  unavailable = { state: "unavailable" };
let db: ReturnType<typeof openDatabase>, now: number;
let service: ReturnType<typeof createMatchService>;
let context: Map<string, Context>;

function reset(
  ordering: Options["ordering"] = "fifo",
  config: Options["matchOnlyExclusion"] | false = { capacity: 2, windowMs: 40 },
) {
  service = createMatchService(db, {
    secure: true,
    now: () => now,
    capacity: 8,
    ordering,
    ticketLifetimeMs: 100,
    ...(config === false ? {} : { matchOnlyExclusion: config }),
  });
}

beforeEach(async () => {
  now = start;
  db = openDatabase(":memory:");
  const auth = sessions(db, true, () => now);
  context = new Map();
  const fixture = new Hono();
  // Capture genuine caller contexts/cookies without exposing even test Match endpoints.
  fixture.get("/:who", (c) => {
    context.set(c.req.param("who"), c);
    return c.body(null);
  });
  for (const id of ids) {
    db.prepare(
      "INSERT INTO identities (id,username,created_at) VALUES (?,?,?)",
    ).run(id, id, now);
    await fixture.request(origin + "/" + id, {
      headers: { Cookie: "__Host-decognito=" + auth.create(id) },
    });
  }
  await fixture.request(origin + "/alder2", {
    headers: { Cookie: "__Host-decognito=" + auth.create("alder") },
  });
  await fixture.request(origin + "/guest");
  // Existing public identities and friendship survive this strictly Match-only action.
  db.prepare("INSERT INTO friends VALUES (?,?)").run("alder", "birch");
  db.prepare("INSERT INTO friends VALUES (?,?)").run("birch", "alder");
  db.prepare(
    "INSERT INTO channel_settings(identity_id, channel, subscribed) VALUES (?, 'music', 1)",
  ).run("alder");
  reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const ctx = (id: string) => context.get(id)!;
const state = (id: string) => service.status(ctx(id));
const exclude = (id: string, ticket: string) =>
  service.excludeCurrentMatch(ctx(id), ticket);
const leave = (id: string, ticket: string) => service.leave(ctx(id), ticket);
const accept = (id: string, ticket: string, stage: string) =>
  service.accept(ctx(id), ticket, stage);
function own(s: MatchState) {
  if (!("ticket" in s)) throw Error("Expected the participant's own ticket");
  return s.ticket;
}
function join(id: string, topics = ["music"]) {
  return service.join(ctx(id), own(service.prepare(ctx(id))), {
    mode: "shared",
    topics,
  });
}
function views() {
  return ids.map((id) => [
    ...ids.map((target) => person(db, id, target)),
    people(db, id, ""),
    channels(db, id),
  ]);
}
const writes = () => db.prepare("SELECT total_changes() AS n").get()!.n;

it.each(["fifo", "shared-overlap"] as const)(
  "%s: exclusion closes the unnamed offer only; either arrival order skips the pair even ahead of a weaker alternative",
  (ordering) => {
    reset(ordering);
    const named = views(),
      before = writes();
    db.exec("PRAGMA query_only=ON");
    const logs = (["log", "warn", "error", "info", "debug"] as const).map(
      (name) => vi.spyOn(console, name),
    );
    const a = own(join("alder", ["music", "art"])),
      b = own(join("birch", ["music", "art"]));
    const offered = (ticket: string) => ({
      state: "offered",
      ticket,
      acceptedByYou: false,
    });
    expect(state("alder")).toEqual(offered(a));
    expect(exclude("birch", b)).toEqual(confirmed);
    expect(state("alder")).toEqual(idle);
    expect(state("birch")).toEqual(idle);
    expect(exclude("birch", b)).toEqual(unconfirmed);
    expect(accept("alder", a, "introduction")).toEqual(unavailable);
    expect(accept("birch", b, "conversation")).toEqual(unavailable);
    const a1 = own(join("alder2", ["music", "art"]));
    const b1 = own(join("birch", ["music", "art"]));
    expect(state("birch")).toEqual({ state: "waiting", ticket: b1 });
    expect(state("alder2")).toEqual({ state: "waiting", ticket: a1 });
    expect(leave("alder2", a1)).toEqual(idle);
    expect(leave("birch", b1)).toEqual(idle);
    // Birch waits first and overlaps more than Cedar. Alder must still get Cedar.
    const b2 = own(join("birch", ["music", "art"]));
    const c = own(join("cedar", ["design"]));
    const a2 = own(join("alder", ["music", "art", "design"]));
    expect(state("alder")).toEqual(offered(a2));
    expect(state("cedar")).toEqual(offered(c));
    expect(state("birch")).toEqual({ state: "waiting", ticket: b2 });
    expect(views()).toEqual(named);
    expect(writes()).toBe(before);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  },
);

it("only the participant's originating session and live offered ticket can act, before or after bilateral choices", () => {
  const a = own(join("alder"));
  expect(exclude("alder", a)).toEqual(unconfirmed); // waiting
  const b = own(join("birch"));
  const initialA = state("alder"),
    initialB = state("birch");
  for (const [who, t] of [
    ["guest", a],
    ["cedar", a],
    ["alder2", a],
    ["alder", b],
    ["birch", a],
    ["alder", "not-a-ticket"],
  ] as const)
    expect(exclude(who, t)).toEqual(unconfirmed);
  expect(state("alder")).toEqual(initialA);
  expect(state("birch")).toEqual(initialB);
  for (const stage of ["introduction", "conversation"])
    for (const [who, t] of [
      ["alder", a],
      ["birch", b],
    ] as const)
      accept(who, t, stage);
  expect(state("alder")).toEqual({ state: "both-consented", ticket: a });
  const before = writes();
  expect(exclude("alder", a)).toEqual(confirmed);
  expect(state("birch")).toEqual(idle);
  expect(accept("birch", b, "conversation")).toEqual(unavailable);
  expect(writes()).toBe(before);
});

it.each([
  "caller-revoked",
  "peer-revoked",
  "peer-retired",
  "ticket-cutoff",
  "prior-end",
  "prior-global-block",
] as const)("does not record after %s or leave a stale grant", (cause) => {
  const a = own(join("alder")),
    b = own(join("birch"));
  switch (cause) {
    case "caller-revoked":
      db.prepare("DELETE FROM sessions WHERE identity_id='alder'").run();
      break;
    case "peer-revoked":
      db.prepare("DELETE FROM sessions WHERE identity_id='birch'").run();
      break;
    case "peer-retired":
      db.prepare("UPDATE identities SET deleted_at=? WHERE id='birch'").run(
        now,
      );
      break;
    case "ticket-cutoff":
      now += 100;
      break;
    case "prior-end":
      expect(leave("birch", b)).toEqual(idle);
      break;
    case "prior-global-block":
      db.prepare("INSERT INTO blocks VALUES ('birch','alder')").run();
      break;
  }
  expect(exclude("alder", a)).toEqual(unconfirmed);
  expect(exclude("birch", b)).toEqual(unconfirmed);
  expect(state("cedar")).toEqual(idle);
  expect(join("cedar").state).toBe("waiting");
  expect(join("dogwood").state).toBe("offered");
});

it("never evicts an unexpired exclusion to make room; refusal leaves the second offer intact and End available", () => {
  reset("fifo", { capacity: 1, windowMs: 40 });
  expect(exclude("alder", own(join("alder")))).toEqual(unconfirmed); // no peer
  const b = own(join("birch"));
  expect(exclude("birch", b)).toEqual(confirmed);
  const c = own(join("cedar")),
    d = own(join("dogwood"));
  const cState = state("cedar"),
    dState = state("dogwood");
  expect(exclude("cedar", c)).toEqual(unconfirmed);
  expect(state("cedar")).toEqual(cState);
  expect(state("dogwood")).toEqual(dState);
  expect(leave("dogwood", d)).toEqual(idle);
  now = start + 39;
  const a2 = own(join("alder")),
    b2 = own(join("birch"));
  expect(state("alder")).toEqual({ state: "waiting", ticket: a2 });
  expect(state("birch")).toEqual({ state: "waiting", ticket: b2 });
  expect(exclude("birch", b)).toEqual(unconfirmed); // no extension by old ticket
  expect(leave("alder", a2)).toEqual(idle);
  expect(leave("birch", b2)).toEqual(idle);
  now = start + 40; // exclusive cutoff, including if caller subsequently reports earlier time
  service.sweep();
  now = start + 1;
  const a3 = own(join("alder")),
    b3 = own(join("birch"));
  expect(state("alder")).toEqual({
    state: "offered",
    ticket: a3,
    acceptedByYou: false,
  });
  expect(accept("birch", b3, "conversation")).toEqual(unavailable);
  expect(exclude("alder", a3)).toEqual(confirmed);
});

it("fails explicitly when disabled and does not pretend exclusions survive a fresh instance", async () => {
  reset("fifo", false);
  const a = own(join("alder"));
  join("birch");
  expect(exclude("alder", a)).toEqual(unconfirmed);
  expect(state("alder").state).toBe("offered");
  reset();
  const a2 = own(join("alder"));
  join("birch");
  expect(exclude("alder", a2)).toEqual(confirmed);
  reset();
  expect(state("alder")).toEqual(idle);
  expect(exclude("alder", a2)).toEqual(unconfirmed);
  expect(join("birch").state).toBe("waiting");
  expect(join("alder").state).toBe("offered");
  const app = createApp(db, origin, () => now);
  expect(
    (
      await app.request(origin + "/api/v1/match/exclude", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
  ).toBe(404);
});

it("rejects unbounded windows, capacities and clocks; caller mutation cannot change the chosen lab bounds", () => {
  for (const limit of [0, 257, Infinity, 1.2])
    expect(() => reset("fifo", { capacity: limit, windowMs: 5 })).toThrow(
      RangeError,
    );
  for (const windowMs of [0, -1, Infinity, 1.2, 3_600_001])
    expect(() => reset("fifo", { capacity: 1, windowMs })).toThrow(RangeError);
  const config = { capacity: 1, windowMs: 1000 };
  reset("fifo", config);
  config.windowMs = 1;
  now = Number.MAX_SAFE_INTEGER - 999;
  expect(() => service.sweep()).toThrow(RangeError);
});

it("does not end or exclude a live pair if its authorization read cannot complete", () => {
  const a = own(join("alder")),
    b = own(join("birch"));
  const aBefore = state("alder"),
    bBefore = state("birch"),
    exec = db.exec.bind(db);
  let refused = false;
  const fault = vi.spyOn(db, "exec").mockImplementation((sql) => {
    if (!refused && sql === "COMMIT") {
      refused = true;
      throw Error("Synthetic read transaction failure");
    }
    return exec(sql);
  });
  expect(exclude("alder", a)).toEqual(unconfirmed);
  expect(refused).toBe(true);
  fault.mockRestore();
  expect(state("alder")).toEqual(aBefore);
  expect(state("birch")).toEqual(bBefore);
  expect(leave("birch", b)).toEqual(idle);
  // Distinguish no partial exclusion from a spurious matching failure.
  expect(join("alder").state).toBe("waiting");
  expect(join("birch").state).toBe("offered");
  expect(exclude("birch", own(state("birch")))).toEqual(confirmed);
});

it("committed retirement releases all and only that identity's pair slots, unlike ending a login or rolling back", () => {
  reset("shared-overlap", { capacity: 3, windowMs: 40 });
  function recordPair(a: Id, b: Id) {
    expect(join(a).state).toBe("waiting");
    const t = own(join(b));
    expect(state(a).state).toBe("offered");
    expect(exclude(b, t)).toEqual(confirmed);
  }
  recordPair("alder", "birch");
  recordPair("alder", "cedar");
  recordPair("birch", "dogwood");
  const c = own(join("cedar"));
  const d = own(join("dogwood"));
  const initial = state("dogwood");
  expect(exclude("cedar", c)).toEqual(unconfirmed); // store full; offer untouched
  const auth = sessions(db, true, () => now);
  const previousSession = auth.read(ctx("alder"));
  if (!previousSession) throw Error("Missing seeded session");
  db.prepare("DELETE FROM sessions WHERE id=?").run(previousSession.session);
  service.afterIdentityExit("alder");
  service.afterIdentityRetired("alder"); // still-active identity, distinct signed-in session
  service.afterIdentityRetired("not-seeded");
  expect(exclude("cedar", c)).toEqual(unconfirmed);
  // Nor does losing one login cause an excluded pair to meet in a replacement login.
  const otherA = own(join("alder2", ["art"])),
    otherB = own(join("birch", ["art"]));
  expect(state("alder2")).toEqual({ state: "waiting", ticket: otherA });
  expect(state("birch")).toEqual({ state: "waiting", ticket: otherB });
  expect(leave("birch", otherB)).toEqual(idle);
  db.exec("BEGIN");
  db.prepare("UPDATE identities SET deleted_at=? WHERE id='alder'").run(now);
  expect(() => service.afterIdentityRetired("alder")).toThrow(
    /committed retirement/,
  );
  db.exec("ROLLBACK");
  expect(state("alder2")).toEqual({ state: "waiting", ticket: otherA });
  expect(exclude("cedar", c)).toEqual(unconfirmed);
  // A committed tombstone reclaims exactly the two matching slots without clock advance.
  db.prepare("UPDATE identities SET deleted_at=? WHERE id='alder'").run(now);
  db.exec("PRAGMA query_only=ON");
  const before = writes();
  expect(service.afterIdentityRetired("alder")).toBeUndefined();
  expect(service.afterIdentityRetired("alder")).toBeUndefined(); // idempotent
  expect(state("dogwood")).toEqual(initial);
  expect(exclude("cedar", c)).toEqual(confirmed);
  expect(accept("dogwood", d, "introduction")).toEqual(unavailable);
  recordPair("birch", "cedar");
  const newB = own(join("birch")),
    newD = own(join("dogwood"));
  expect(state("birch")).toEqual({ state: "waiting", ticket: newB });
  expect(state("dogwood")).toEqual({ state: "waiting", ticket: newD }); // unrelated rule preserved
  expect(writes()).toBe(before);
});
