import { Hono } from "hono";
import { z } from "zod";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import {
  createMatchService,
  type MatchState,
} from "../server/match-service.ts";

const origin = "https://decognito.test";
const fixtureEpoch = Date.UTC(2026, 11, 11);
let db: ReturnType<typeof openDatabase>;
let now: number;
let service: ReturnType<typeof createMatchService>;
let fixture: Hono;
let cookies: Record<string, string | undefined>;
const unavailable = { state: "unavailable" };
const idle = { state: "idle" };
const anywhere = { mode: "anywhere", topics: [] };
const shared = (...topics: string[]) => ({ mode: "shared", topics });

function setup(ordering: "fifo" | "shared-overlap" = "fifo", capacity = 8) {
  service = createMatchService(db, {
    secure: true,
    now: () => now,
    capacity,
    ticketLifetimeMs: 100,
    ordering,
  });
  // These routes exist only on an in-process test Hono, never on the product app.
  fixture = new Hono();
  fixture.get("/state", (c) => c.json(service.status(c)));
  fixture.post("/prepare", (c) => c.json(service.prepare(c)));
  fixture.post("/join", async (c) => {
    const { ticket, choice } = z
      .object({ ticket: z.string(), choice: z.unknown() })
      .parse(await c.req.json());
    return c.json(service.join(c, ticket, choice));
  });
  fixture.post("/accept", async (c) => {
    const { ticket, stage } = z
      .object({ ticket: z.string(), stage: z.unknown() })
      .parse(await c.req.json());
    return c.json(service.accept(c, ticket, stage));
  });
  fixture.post("/leave", async (c) => {
    const { ticket } = z
      .object({ ticket: z.string() })
      .parse(await c.req.json());
    return c.json(service.leave(c, ticket));
  });
}
beforeEach(() => {
  now = fixtureEpoch;
  db = openDatabase(":memory:");
  const auth = sessions(db, true, () => now);
  cookies = {};
  for (const id of ["alder", "birch", "cedar", "dogwood", "elmwood"]) {
    db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES (?,?,?)",
    ).run(id, id, now);
    cookies[id] = "__Host-decognito=" + auth.create(id);
  }
  cookies["other-alder-session"] = "__Host-decognito=" + auth.create("alder");
  setup();
});
afterEach(() => db.close());

async function call(
  who: string,
  path: string,
  data?: unknown,
): Promise<MatchState> {
  const headers = new Headers({ Origin: origin });
  const token = cookies[who];
  if (token) headers.set("Cookie", token);
  if (data !== undefined) headers.set("Content-Type", "application/json");
  const response = await fixture.request(
    origin + path,
    data === undefined
      ? { headers }
      : { headers, method: "POST", body: JSON.stringify(data) },
  );
  expect(response.status).toBe(200);
  return response.json() as Promise<MatchState>;
}
const state = (who: string) => call(who, "/state");
const prepare = (who: string) => call(who, "/prepare", {});
const submitJoin = (who: string, ticket: string, choice: unknown) =>
  call(who, "/join", { ticket, choice });
async function join(who: string, choice: unknown) {
  const r = await prepare(who);
  if (!("ticket" in r)) return r;
  return submitJoin(who, r.ticket, choice);
}
const accept = (who: string, ticket: string, stage: string) =>
  call(who, "/accept", { ticket, stage });
const leave = (who: string, ticket: string) => call(who, "/leave", { ticket });
function ticket(result: MatchState) {
  if (!("ticket" in result)) throw new Error("Expected own ticket");
  return result.ticket;
}
function block(a: string, b: string) {
  db.prepare("INSERT INTO blocks VALUES (?,?)").run(a, b);
}
function changes() {
  return db.prepare("SELECT total_changes() AS n").get()!.n;
}

it("requires deliberate enrollment and accepts only bounded explicit curated topics, not stored private interests", async () => {
  db.prepare(
    "INSERT INTO channel_settings(identity_id,channel,subscribed) VALUES (?,'music',1)",
  ).run("alder");
  db.prepare(
    "INSERT INTO channel_settings(identity_id,channel,subscribed) VALUES (?,'music',1)",
  ).run("birch");
  expect(await state("alder")).toEqual(idle);
  expect(await join("guest", anywhere)).toEqual(unavailable);
  for (const bad of [
    null,
    {},
    shared(),
    shared("unknown-channel"),
    shared("music", "music"),
    shared(...Array(25).fill("music")),
    { ...anywhere, username: "birch" },
    { ...anywhere, inferFromProfile: true },
  ]) {
    expect(await join("alder", bad)).toEqual(unavailable);
    expect((await state("alder")).state).toBe("ready");
  }
  expect((await join("alder", shared("art"))).state).toBe("waiting");
  expect((await join("birch", shared("music"))).state).toBe("waiting");
  // Even a valid extra join cannot widen the first choice or reset its lifetime.
  const initial = await state("alder");
  now += 30;
  expect(await join("alder", anywhere)).toEqual(initial);
  expect(await state("cedar")).toEqual(idle);
  const replacement = ticket(await state("birch"));
  expect(await leave("birch", replacement)).toEqual(idle);
  // Both must deliberately choose Anywhere for zero overlap.
  expect((await join("birch", anywhere)).state).toBe("waiting");
  expect(await leave("alder", ticket(initial))).toEqual(idle);
  const a = await join("alder", anywhere);
  expect(a.state).toBe("offered");
  expect(ticket(a)).not.toBe(ticket(initial));
  expect(await accept("alder", ticket(initial), "introduction")).toEqual(
    unavailable,
  );
  expect(await leave("birch", replacement)).toEqual(unavailable);
});

it("uses separate bilateral introduction and conversation consent and exposes only the caller's ticket and own choice", async () => {
  const before = changes();
  const a = ticket(await join("alder", shared("football", "music")));
  const b = ticket(await join("birch", shared("music")));
  expect(a).not.toBe(b);
  expect(a).toMatch(/^[0-9a-f-]{36}$/);
  expect(await state("alder")).toEqual({
    state: "offered",
    ticket: a,
    acceptedByYou: false,
  });
  expect(await state("cedar")).toEqual(idle);
  expect(await state("guest")).toEqual(unavailable);
  expect(await state("other-alder-session")).toEqual(unavailable);
  expect(await accept("other-alder-session", a, "introduction")).toEqual(
    unavailable,
  );
  expect(await accept("alder", b, "introduction")).toEqual(unavailable);
  expect(await accept("birch", b, "unknown")).toEqual(unavailable);
  expect(await accept("birch", b, "conversation")).toEqual(unavailable);
  expect(await accept("alder", a, "introduction")).toEqual({
    state: "offered",
    ticket: a,
    acceptedByYou: true,
  });
  expect(await state("birch")).toEqual({
    state: "offered",
    ticket: b,
    acceptedByYou: false,
  });
  expect(await accept("birch", b, "introduction")).toEqual({
    state: "introduced",
    ticket: b,
    acceptedByYou: false,
  });
  expect(await accept("alder", a, "introduction")).toEqual({
    state: "introduced",
    ticket: a,
    acceptedByYou: false,
  });
  expect(await accept("birch", b, "conversation")).toEqual({
    state: "introduced",
    ticket: b,
    acceptedByYou: true,
  });
  expect(await state("alder")).toEqual({
    state: "introduced",
    ticket: a,
    acceptedByYou: false,
  });
  expect(await accept("alder", a, "conversation")).toEqual({
    state: "both-consented",
    ticket: a,
  });
  expect(await state("birch")).toEqual({ state: "both-consented", ticket: b });
  expect(await leave("cedar", a)).toEqual(unavailable);
  expect(await leave("alder", a)).toEqual(idle);
  expect(await state("birch")).toEqual(idle);
  expect(await accept("birch", b, "conversation")).toEqual(unavailable);
  expect(changes()).toBe(before);
});

it.each([
  ["alder", "birch"],
  ["birch", "alder"],
])(
  "honors committed blocks in both directions before offers and late in the consent flow (%s to %s)",
  async (a, b) => {
    block(a, b);
    expect((await join("alder", anywhere)).state).toBe("waiting");
    expect((await join("birch", anywhere)).state).toBe("waiting");
    expect(await leave("birch", ticket(await state("birch")))).toEqual(idle);
    db.prepare("DELETE FROM blocks WHERE owner=? AND target=?").run(a, b);
    const ta = ticket(await state("alder")),
      tb = ticket(await join("birch", anywhere));
    expect((await accept("alder", ta, "introduction")).state).toBe("offered");
    block(a, b);
    expect(await accept("birch", tb, "introduction")).toEqual(unavailable);
    expect(await state("alder")).toEqual(idle);
    db.prepare("DELETE FROM blocks WHERE owner=? AND target=?").run(a, b);
    expect(await state("birch")).toEqual(idle);
  },
);

it("committed block lifecycle hook invalidates an existing offer even when unblocked before the next read", async () => {
  const a = ticket(await join("alder", anywhere)),
    b = ticket(await join("birch", anywhere));
  expect((await accept("alder", a, "introduction")).state).toBe("offered");
  expect((await accept("birch", b, "introduction")).state).toBe("introduced");
  block("birch", "alder");
  service.afterBlock("birch", "alder");
  db.prepare("DELETE FROM blocks WHERE owner='birch' AND target='alder'").run();
  expect(await accept("alder", a, "conversation")).toEqual(unavailable);
  expect(await state("birch")).toEqual(idle);
});

it.each(["revoke", "expire", "retire", "identity-exit"] as const)(
  "invalidates a pending other-side choice on %s without reopening it",
  async (cause) => {
    const a = ticket(await join("alder", anywhere)),
      b = ticket(await join("birch", anywhere));
    expect((await accept("birch", b, "introduction")).state).toBe("offered");
    switch (cause) {
      case "revoke":
        db.prepare("DELETE FROM sessions WHERE identity_id='birch'").run();
        break;
      case "expire":
        db.prepare(
          "UPDATE sessions SET expires_at=? WHERE identity_id='birch'",
        ).run(now);
        break;
      case "retire":
        db.prepare("UPDATE identities SET deleted_at=? WHERE id='birch'").run(
          now,
        );
        break;
      case "identity-exit":
        service.afterIdentityExit("birch");
        break;
    }
    expect(await accept("alder", a, "introduction")).toEqual(unavailable);
    expect(await state("alder")).toEqual(idle);
    expect(await state("birch")).toEqual(
      cause === "identity-exit" ? idle : unavailable,
    );
  },
);

it("uses the first participant's exact deadline for both sides, resists clock rollback, and reclaims bounded capacity", async () => {
  setup("fifo", 2);
  const a = ticket(await join("alder", anywhere));
  now += 30;
  const b = ticket(await join("birch", anywhere));
  expect((await state("birch")).state).toBe("offered");
  expect(await join("cedar", anywhere)).toEqual(unavailable);
  now = fixtureEpoch + 99;
  expect(ticket(await join("alder", anywhere))).toBe(a);
  expect(await state("birch")).toEqual({
    state: "offered",
    ticket: b,
    acceptedByYou: false,
  });
  now++;
  service.sweep();
  expect(await state("birch")).toEqual(idle);
  now -= 50;
  expect(await accept("birch", b, "introduction")).toEqual(unavailable);
  expect((await join("cedar", anywhere)).state).toBe("waiting");
  expect((await join("dogwood", anywhere)).state).toBe("offered");
});

it.each([
  ["fifo", "alder", "birch"],
  ["shared-overlap", "birch", "alder"],
] as const)(
  "evaluates %s against the same volunteer set without leaking which topics were shared",
  async (ordering, chosen, unchosen) => {
    setup(ordering);
    const a = ticket(await join("alder", shared("music")));
    const b = ticket(await join("birch", shared("technology", "design")));
    const c = ticket(
      await join("cedar", shared("music", "technology", "design")),
    );
    expect(await state(chosen)).toEqual({
      state: "offered",
      ticket: chosen === "alder" ? a : b,
      acceptedByYou: false,
    });
    expect(await state(unchosen)).toEqual({
      state: "waiting",
      ticket: unchosen === "alder" ? a : b,
    });
    expect(await state("cedar")).toEqual({
      state: "offered",
      ticket: c,
      acceptedByYou: false,
    });
  },
);

it("breaks equal eligible score by arrival, reserves each only once, and cannot return another user's control handle", async () => {
  setup("shared-overlap");
  const a = ticket(await join("alder", shared("music")));
  const b = ticket(await join("birch", shared("design")));
  const c = ticket(await join("cedar", shared("music", "design")));
  const d = ticket(await join("dogwood", shared("design")));
  expect(await state("alder")).toEqual({
    state: "offered",
    ticket: a,
    acceptedByYou: false,
  });
  expect(await leave("cedar", a)).toEqual(unavailable);
  expect(await leave("cedar", c)).toEqual(idle);
  expect(await state("alder")).toEqual(idle);
  expect(await state("birch")).toEqual({
    state: "offered",
    ticket: b,
    acceptedByYou: false,
  });
  expect(await state("dogwood")).toEqual({
    state: "offered",
    ticket: d,
    acceptedByYou: false,
  });
});

it("loses transient offers on a clean service restart and exposes no deployed match route", async () => {
  const b4 = changes();
  const a = ticket(await join("alder", anywhere));
  await join("birch", anywhere);
  setup();
  expect(await state("alder")).toEqual(idle);
  expect(await state("birch")).toEqual(idle);
  expect(await accept("alder", a, "introduction")).toEqual(unavailable);
  expect(changes()).toBe(b4);
  const app = createApp(db, origin, () => now);
  for (const path of ["/api/v1/match", "/api/v1/match/join"]) {
    expect(
      (
        await app.request(origin + path, {
          method: "GET",
          headers: { Origin: origin },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(origin + path, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(404);
  }
});

it("rejects unbounded candidate configuration and bad clocks", () => {
  for (const capacity of [0, 1, 257, Infinity])
    expect(() => setup("fifo", capacity)).toThrow(RangeError);
  setup();
  now = NaN;
  expect(() => service.sweep()).toThrow(RangeError);
  now = Number.MAX_SAFE_INTEGER;
  expect(() => service.sweep()).toThrow(RangeError);
});

it("cannot enter discovery via a delayed join replay after cancel, expiry or a new instance", async () => {
  const first = ticket(await prepare("alder"));
  const other = ticket(await join("birch", anywhere));
  expect(await state("birch")).toEqual({ state: "waiting", ticket: other });
  expect(await submitJoin("guest", first, anywhere)).toEqual(unavailable);
  expect(await submitJoin("other-alder-session", first, anywhere)).toEqual(
    unavailable,
  );
  expect(await submitJoin("cedar", first, anywhere)).toEqual(unavailable);
  expect((await submitJoin("alder", first, anywhere)).state).toBe("offered");
  expect(await leave("alder", first)).toEqual(idle);
  expect(await submitJoin("alder", first, anywhere)).toEqual(unavailable);
  const second = ticket(await prepare("alder"));
  expect(second).not.toBe(first);
  expect(await submitJoin("alder", first, anywhere)).toEqual(unavailable);
  expect(await state("alder")).toEqual({ state: "ready", ticket: second });
  now += 100;
  expect(await submitJoin("alder", second, anywhere)).toEqual(unavailable);
  const third = ticket(await prepare("alder"));
  setup();
  expect(await submitJoin("alder", third, anywhere)).toEqual(unavailable);
  expect(await state("alder")).toEqual(idle);
});

it("does not give an early inert ticket priority over an earlier actual opt-in", async () => {
  const a = ticket(await prepare("alder"));
  const b = ticket(await join("birch", shared("design")));
  await submitJoin("alder", a, shared("music"));
  const c = ticket(await join("cedar", shared("music", "design")));
  expect(await state("birch")).toEqual({
    state: "offered",
    ticket: b,
    acceptedByYou: false,
  });
  expect(await state("alder")).toEqual({ state: "waiting", ticket: a });
  expect(await state("cedar")).toEqual({
    state: "offered",
    ticket: c,
    acceptedByYou: false,
  });
});
