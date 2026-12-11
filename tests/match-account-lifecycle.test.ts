import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createMatchAccountFixture,
  fixtureOrigin,
} from "../labs/match-account-lifecycle/host.ts";
import type { MatchState } from "../server/match-service.ts";

const epoch = Date.UTC(2026, 11, 11),
  password = "AnV98$mpd!7Ki#2cwSRqL9";
let host: ReturnType<typeof createMatchAccountFixture>, now: number;
beforeEach(() => {
  now = epoch;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  host = createMatchAccountFixture({
    now: () => now,
    capacity: 8,
    ticketLifetimeMs: 100,
    ordering: "fifo",
    sweepEveryMs: 10,
    matchOnlyExclusion: { capacity: 1, windowMs: 1000 },
  });
});
afterEach(() => {
  host.close();
  vi.useRealTimers();
});
function account(path: string, cookie = "", method = "GET", body?: unknown) {
  return host.account(
    new Request(fixtureOrigin + "/api/v1" + path, {
      method,
      headers: {
        Origin: fixtureOrigin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}
function cookie(res: Response, status: number) {
  expect(res.status).toBe(status);
  const c = res.headers
    .getSetCookie()
    .find((s) => s.startsWith("decognito="))
    ?.split(";")[0];
  if (!c) throw new Error("Expected a synthetic account cookie");
  return c;
}
async function register(username: string) {
  return cookie(
    await account("/auth/register", "", "POST", {
      username,
      password,
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    }),
    201,
  );
}
async function login(username: string) {
  return cookie(
    await account("/auth/login", "", "POST", { username, password }),
    200,
  );
}
function own(s: MatchState) {
  if (!("ticket" in s)) throw new Error("Expected own ticket");
  return s.ticket;
}
const shared = { mode: "shared", topics: ["music"] };
function enter(c: string) {
  return own(host.join(c, own(host.prepare(c)), shared));
}
const idle = { state: "idle" },
  unavailable = { state: "unavailable" };

it("uses real login cookies, never opts in from account preferences, and observes a committed block even if ordinary unblock is next", async () => {
  const a = await register("silverfern"),
    b = await register("copperbirch");
  expect(
    (await account("/me/interests", b, "PUT", { interests: ["music"] })).status,
  ).toBe(200);
  expect(host.status(a)).toEqual(idle);
  expect(host.status(b)).toEqual(idle);
  const p = own(host.prepare(a));
  expect(host.join(a, p, shared).state).toBe("waiting");
  expect(host.status(b)).toEqual(idle);
  const q = enter(b);
  expect(host.accept(a, p, "introduction").state).toBe("offered");
  expect(host.accept(b, q, "introduction").state).toBe("introduced");
  expect(
    (await account("/people/copperbirch/block", a, "PUT", { active: true }))
      .status,
  ).toBe(200);
  // No Match call or timed sweep between the two account operations.
  expect(
    (await account("/people/copperbirch/block", a, "PUT", { active: false }))
      .status,
  ).toBe(200);
  expect(host.status(b)).toEqual(idle);
  expect(host.accept(a, p, "conversation")).toEqual(unavailable);
  expect(host.join(b, q, shared)).toEqual(unavailable);
  const next = enter(a);
  expect(host.leave(a, next)).toEqual(idle);
  expect(host.join(a, next, shared)).toEqual(unavailable);
  expect((await account("/match", a)).status).toBe(404);
});

it("revokes exactly the real originating session, including remote revocation and password rotation", async () => {
  const a = await register("silverfern"),
    b = await register("copperbirch"),
    a2 = await login("silverfern"),
    b2 = await login("copperbirch");
  const x = enter(a),
    y = enter(b);
  expect((await account("/auth/logout", a2, "POST", {})).status).toBe(200);
  expect(host.status(a)).toEqual({
    state: "offered",
    ticket: x,
    acceptedByYou: false,
  });
  expect(host.status(a2)).toEqual(unavailable);
  const sessions = (await (await account("/me/sessions", b)).json())
    .sessions as { id: string; current: boolean }[];
  const current = sessions.find((s) => s.current)!;
  expect(
    (await account("/me/sessions/" + current.id, b2, "DELETE")).status,
  ).toBe(200);
  expect(host.status(b)).toEqual(unavailable);
  expect(host.status(a)).toEqual(idle);
  expect(host.accept(b2, y, "introduction")).toEqual(unavailable);
  const z = enter(a);
  enter(b2);
  const replaced = cookie(
    await account("/me/password", a, "PUT", {
      current: password,
      next: "U43?qqvX&8pkR5DLz72mW$",
    }),
    200,
  );
  expect(host.status(a)).toEqual(unavailable);
  expect(host.status(replaced)).toEqual(idle);
  expect(host.status(b2)).toEqual(idle);
  expect(host.join(replaced, z, shared)).toEqual(unavailable);
});

it("preserves an existing temporary exclusion through failed retirement and logout, and reclaims its slot only on committed retirement", async () => {
  const a = await register("silverfern"),
    b = await register("copperbirch"),
    c = await register("raincedar"),
    d = await register("goldwillow");
  const x = enter(a);
  enter(b);
  expect(host.exclude(a, x)).toEqual({ exclusion: "recorded" });
  const y = enter(c);
  enter(d);
  expect(host.exclude(c, y)).toEqual({ exclusion: "not-confirmed" });
  expect(
    (
      await account("/me", a, "DELETE", {
        password: "synthetic incorrect password",
      })
    ).status,
  ).toBe(401);
  expect(host.exclude(c, y)).toEqual({ exclusion: "not-confirmed" });
  expect((await account("/auth/logout", a, "POST", {})).status).toBe(200);
  const again = await login("silverfern");
  enter(b);
  const za = enter(again);
  expect(host.status(again)).toEqual({ state: "waiting", ticket: za });
  expect(host.exclude(c, y)).toEqual({ exclusion: "not-confirmed" });
  expect((await account("/me", again, "DELETE", { password })).status).toBe(
    200,
  );
  expect(host.status(again)).toEqual(unavailable);
  expect(host.exclude(c, y)).toEqual({ exclusion: "recorded" });
});

it("runs a quiet-time expiry sweep without polling and does not reinstate entries after the clock returns", async () => {
  const a = await register("silverfern"),
    b = await register("copperbirch");
  const x = enter(a);
  enter(b);
  now = epoch + 100;
  vi.advanceTimersByTime(10);
  now = epoch + 10; // Without that timer, both tickets would still look current.
  expect(host.status(a)).toEqual(idle);
  expect(host.status(b)).toEqual(idle);
  expect(host.join(a, x, shared)).toEqual(unavailable);
});

it("stops the Match instance on housekeeping failure without breaking normal account access or silently rearming it", async () => {
  const a = await register("silverfern"),
    x = enter(a);
  expect(host.running()).toBe(true);
  now = NaN;
  vi.advanceTimersByTime(10);
  now = epoch;
  expect(host.running()).toBe(false);
  expect(host.prepare(a)).toEqual(unavailable);
  expect(host.join(a, x, shared)).toEqual(unavailable);
  expect((await account("/me", a)).status).toBe(200);
  expect(host.running()).toBe(false);
  host.close();
  expect(host.status(a)).toEqual(unavailable);
  await expect(account("/me", a)).rejects.toThrow("unavailable");
});

it("does not queue credentials or admit Match calls during an unfinished account operation", async () => {
  const a = await register("silverfern"),
    x = enter(a);
  const pending = account("/me", a);
  expect(host.prepare(a)).toEqual(unavailable);
  expect(host.leave(a, x)).toEqual(unavailable);
  await expect(account("/me", a)).rejects.toThrow("unavailable");
  expect((await pending).status).toBe(200);
  expect(host.status(a)).toEqual({ state: "waiting", ticket: x });
});
