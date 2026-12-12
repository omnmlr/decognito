import { Context } from "hono";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  createMatchAccountFixture,
  fixtureOrigin,
} from "../labs/match-account-lifecycle/host.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import {
  createMatchService,
  type MatchState,
} from "../server/match-service.ts";

const epoch = Date.UTC(2026, 11, 12);
const lifetime = 1_000;
const shared = { mode: "shared", topics: ["music"] };
const idle = { state: "idle" };
const denied = { state: "unavailable" };
function own(result: MatchState) {
  if (!("ticket" in result)) throw Error("Expected a synthetic ticket");
  return result.ticket;
}

// A fixed cohort, not an arrival or priority comparison. Seed like the
// voluntary service suite: no bulk signups, clocks advanced only between stages.
it("counts offered, introduced and mutually consenting reservations against the same FIFO cap until the older ticket expires", () => {
  let now = epoch;
  const db = openDatabase(":memory:");
  try {
    const auth = sessions(db, false, () => now);
    const core = createMatchService(db, {
      secure: false,
      now: () => now,
      capacity: 256,
      ticketLifetimeMs: lifetime,
      ordering: "fifo",
    });
    const insert = db.prepare(
      "INSERT INTO identities(id, username, created_at) VALUES (?,?,?)",
    );
    function identity(index: number) {
      const name = "synthetic" + index;
      insert.run(name, name, now);
      return new Context(
        new Request(fixtureOrigin, {
          headers: { cookie: "decognito=" + auth.create(name) },
        }),
      );
    }
    function enter(c: Context, first: boolean) {
      const ticket = own(core.prepare(c));
      const joined = core.join(c, ticket, shared);
      expect(joined).toEqual(
        first
          ? { state: "waiting", ticket }
          : { state: "offered", ticket, acceptedByYou: false },
      );
      return { c, ticket };
    }
    const pairs = Array.from({ length: 128 }, (_, i) => {
      const a = enter(identity(2 * i), true);
      if (i === 127) {
        // Exactly 255 active: 127 reservations plus a single waiting entrant.
        expect(core.status(a.c)).toEqual({
          state: "waiting",
          ticket: a.ticket,
        });
        now += 20; // Younger final ticket, but the older partner's cutoff binds.
      }
      const b = enter(identity(2 * i + 1), false);
      expect(core.status(a.c)).toEqual({
        state: "offered",
        ticket: a.ticket,
        acceptedByYou: false,
      });
      return { a, b };
    });
    const next = identity(256);
    expect(core.prepare(next)).toEqual(denied);
    expect(core.status(next)).toEqual(idle);
    now = epoch + 400;
    for (const { a } of pairs.slice(0, 96)) {
      expect(core.accept(a.c, a.ticket, "introduction")).toEqual({
        state: "offered",
        ticket: a.ticket,
        acceptedByYou: true,
      });
    }

    now = epoch + lifetime - 1;
    let introduced = 0,
      bilateral = 0;
    for (const [i, { a, b }] of pairs.entries()) {
      expect(core.status(b.c)).toEqual({
        state: "offered",
        ticket: b.ticket,
        acceptedByYou: false,
      });
      if (i >= 64) continue;
      const result = core.accept(b.c, b.ticket, "introduction");
      expect(result).toEqual({
        state: "introduced",
        ticket: b.ticket,
        acceptedByYou: false,
      });
      if (result.state === "introduced") introduced++;
      // An old confirmation replay is not willingness to converse.
      expect(core.accept(a.c, a.ticket, "introduction")).toEqual({
        state: "introduced",
        ticket: a.ticket,
        acceptedByYou: false,
      });
      if (i >= 32) continue;
      expect(core.accept(a.c, a.ticket, "conversation")).toEqual({
        state: "introduced",
        ticket: a.ticket,
        acceptedByYou: true,
      });
      const end = core.accept(b.c, b.ticket, "conversation");
      expect(end).toEqual({ state: "both-consented", ticket: b.ticket });
      if (end.state === "both-consented") bilateral++;
    }
    expect([pairs.length, introduced, bilateral]).toEqual([128, 64, 32]);
    expect(core.prepare(next)).toEqual(denied);
    now++;
    // A previously confirmed participant on the other side cannot extend
    // either ticket. The first late action itself triggers normal sweep.
    for (const { b } of pairs.slice(64, 96)) {
      expect(core.accept(b.c, b.ticket, "introduction")).toEqual(denied);
    }
    for (const { a, b } of pairs) {
      expect(core.status(a.c)).toEqual(idle);
      expect(core.status(b.c)).toEqual(idle);
    }
    expect(core.status(next)).toEqual(idle);
    const fresh = enter(next, true);
    now++;
    const { b } = pairs.at(-1)!;
    expect(core.join(b.c, b.ticket, shared)).toEqual(denied);
    expect(core.accept(b.c, b.ticket, "introduction")).toEqual(denied);
    expect(core.status(fresh.c)).toEqual({
      state: "waiting",
      ticket: fresh.ticket,
    });
    expect(enter(b.c, false).ticket === b.ticket).toBe(false);
  } finally {
    db.close();
  }
}, 30_000);

// Lab-only envelope: no path, listener or client contract. Validate a bounded
// byte frame before decoding; the existing host supplies authorization and
// lifecycle reconciliation. Never accept an actor, peer or session in the frame.
type Host = ReturnType<typeof createMatchAccountFixture>;
const ticket = z.uuid();
const action = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("status") }),
  z.strictObject({ op: z.literal("prepare") }),
  z.strictObject({ op: z.literal("join"), ticket, choice: z.unknown() }),
  z.strictObject({
    op: z.literal("accept"),
    ticket,
    stage: z.enum(["introduction", "conversation"]),
  }),
  z.strictObject({ op: z.literal("leave"), ticket }),
  z.strictObject({ op: z.literal("exclude"), ticket }),
]);
function admission(host: Host, headers: Headers, frame: Uint8Array) {
  const reply = (value: unknown) =>
    Response.json(value, { headers: { "Cache-Control": "no-store" } });
  if (headers.get("Origin") !== fixtureOrigin || frame.byteLength > 4096)
    return reply(denied);
  const cookie = headers.get("Cookie") ?? "";
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame));
  } catch {
    return reply(denied);
  }
  const result = action.safeParse(raw);
  if (!result.success) return reply(denied);
  const cmd = result.data;
  switch (cmd.op) {
    case "status":
      return reply(host.status(cookie));
    case "prepare":
      return reply(host.prepare(cookie));
    case "join":
      return reply(host.join(cookie, cmd.ticket, cmd.choice));
    case "accept":
      return reply(host.accept(cookie, cmd.ticket, cmd.stage));
    case "leave":
      return reply(host.leave(cookie, cmd.ticket));
    case "exclude":
      return reply(
        host.exclude(cookie, cmd.ticket).exclusion === "recorded"
          ? { exclusion: "recorded" }
          : denied,
      );
  }
}

it("keeps delayed controls opaque across a full two-seat lifecycle, exit, unblock, exclusion and explicit re-entry", async () => {
  let now = epoch;
  const host = createMatchAccountFixture({
    now: () => now,
    capacity: 2,
    ticketLifetimeMs: lifetime,
    ordering: "fifo",
    sweepEveryMs: 60_000,
    matchOnlyExclusion: { capacity: 1, windowMs: 2_000 },
  });
  try {
    const password = "AnV98$mpd!7Ki#2cwSRqL9";
    function account(
      path: string,
      body: unknown,
      cookie = "",
      method = "POST",
    ) {
      return host.account(
        new Request(fixtureOrigin + "/api/v1" + path, {
          method,
          headers: {
            Origin: fixtureOrigin,
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    }
    async function session(username: string, existing = false) {
      const res = await (existing
        ? account("/auth/login", { username, password })
        : account("/auth/register", {
            username,
            password,
            policy: true,
            permanentUsername: true,
            savedPassword: true,
          }));
      expect(res.status).toBe(existing ? 200 : 201);
      const cookie = res.headers
        .getSetCookie()
        .find((s) => s.startsWith("decognito="))
        ?.split(";")[0];
      if (!cookie) throw Error("Missing synthetic session");
      return cookie;
    }
    async function send(
      cookie: string,
      cmd: unknown,
      origin = fixtureOrigin,
      size = 0,
    ) {
      const res = admission(
        host,
        new Headers({ Cookie: cookie, Origin: origin }),
        new TextEncoder().encode(JSON.stringify(cmd).padEnd(size)),
      );
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      return (await res.json()) as MatchState | { exclusion: "recorded" };
    }
    async function enter(cookie: string, waiting: boolean) {
      const prepared = await send(cookie, { op: "prepare" });
      if (!("state" in prepared)) throw Error("Missing owner state");
      const ticket = own(prepared);
      expect(prepared).toEqual({ state: "ready", ticket });
      expect(
        await send(cookie, { op: "join", ticket, choice: shared }),
      ).toEqual(
        waiting
          ? { state: "waiting", ticket }
          : { state: "offered", ticket, acceptedByYou: false },
      );
      return ticket;
    }
    const a = await session("silverfern"),
      b = await session("copperbirch"),
      other = await session("silverfern", true);
    const status = { op: "status" };
    expect(await send("", status)).toEqual(denied);
    expect(await send(a, status, "null")).toEqual(denied);
    expect(await send(a, { ...status, peer: "unused" })).toEqual(denied);
    // Same valid ASCII status request, differing only in trailing whitespace.
    expect(await send(a, status, fixtureOrigin, 4096)).toEqual(idle);
    expect(await send(a, status, fixtureOrigin, 4097)).toEqual(denied);
    expect(await send(a, status)).toEqual(idle);
    const x = await enter(a, true),
      y = await enter(b, false);
    expect(await send(other, status)).toEqual(denied);
    now += 200;
    const confirm = { op: "accept", stage: "introduction", ticket: x };
    expect(await send(other, confirm)).toEqual(denied);
    expect(await send(a, confirm)).toEqual({
      state: "offered",
      ticket: x,
      acceptedByYou: true,
    });
    expect(await send(b, { op: "leave", ticket: y })).toEqual(idle);
    expect(await send(a, confirm)).toEqual(denied);
    expect(await send(a, status)).toEqual(idle);

    const u = await enter(a, true),
      v = await enter(b, false);
    now += 200;
    for (const active of [true, false]) {
      expect(
        (await account("/people/copperbirch/block", { active }, a, "PUT"))
          .status,
      ).toBe(200);
    }
    expect(await send(a, { ...confirm, ticket: u })).toEqual(denied);
    expect(await send(b, { op: "join", ticket: v, choice: shared })).toEqual(
      denied,
    );
    expect(await send(b, status)).toEqual(idle);
    const e = await enter(a, true);
    await enter(b, false);
    expect(await send(a, { op: "exclude", ticket: e })).toEqual({
      exclusion: "recorded",
    });
    expect(await send(b, status)).toEqual(idle);
    expect((await account("/auth/logout", {}, a)).status).toBe(200);
    expect(await send(a, status)).toEqual(denied);
    await enter(b, true);
    await enter(other, true); // The pair rule survives logout and reversed order.
    now += lifetime;
    expect(await send(b, status)).toEqual(idle);
    expect(await send(other, status)).toEqual(idle);
    now += lifetime;
    expect(await send(other, status)).toEqual(idle);
    await enter(other, true);
    const last = await enter(b, false);
    expect((await account("/auth/logout", {}, other)).status).toBe(200);
    expect(await send(b, { ...confirm, ticket: last })).toEqual(denied);
    expect(await send(b, status)).toEqual(idle);
  } finally {
    host.close();
  }
}, 30_000);
