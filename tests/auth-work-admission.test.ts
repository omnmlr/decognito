import { describe, expect, it, vi } from "vitest";
import * as auth from "../server/auth.ts";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";

const { admission } = auth;

const tenMinutes = 600_000;
const shared = "synthetic-school-network";
const valid = async () => true;

describe("password work on a shared network", () => {
  it("leaves login allowances untouched when both hashing slots are in use", async () => {
    const limits = admission(() => 0);
    const finish = Promise.withResolvers<boolean>();
    const running = [
      limits.work(() => finish.promise),
      limits.work(() => finish.promise),
    ];
    const check = vi.fn(valid);
    try {
      expect(await limits.login(shared, "browser", "alder", check)).toEqual({
        wait: 2,
        ok: false,
      });
      expect(check).not.toHaveBeenCalled();
    } finally {
      finish.resolve(true);
      await Promise.all(running);
    }
    // A one-token allowance distinguishes zero debits from even one.
    expect(limits.budget("login-network", shared, 1, tenMinutes)).toBe(0);
    expect(
      limits.budget("login-user-network", `${shared}:alder`, 1, tenMinutes),
    ).toBe(0);
    expect(await limits.login(shared, "browser", "alder", check)).toEqual({
      wait: 0,
      ok: true,
    });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("preserves the network's last available check when a narrower allowance is full", async () => {
    const limits = admission(() => 0);
    for (let i = 0; i < 15; i++)
      expect(await limits.login(shared, "one", "alder", valid)).toEqual({
        wait: 0,
        ok: true,
      });
    for (let i = 0; i < 24; i++)
      expect(limits.budget("login-network", shared, 40, tenMinutes)).toBe(0);
    const check = vi.fn(valid);
    expect(await limits.login(shared, "one", "alder", check)).toEqual({
      wait: 600,
      ok: false,
    });
    expect(check).not.toHaveBeenCalled();
    expect(await limits.login(shared, "another", "birch", check)).toEqual({
      wait: 0,
      ok: true,
    });
    expect(await limits.login(shared, "third", "cedar", check)).toEqual({
      wait: 600,
      ok: false,
    });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("does not allocate half a login when the bounded map has just one free key", async () => {
    let now = 0;
    const limits = admission(() => now);
    for (let i = 0; i < 11_999; i++)
      limits.budget("synthetic", String(i), 1, tenMinutes);
    const check = vi.fn(valid);
    expect(await limits.login(shared, "one", "alder", check)).toEqual({
      wait: 60,
      ok: false,
    });
    expect(limits.budget("unrelated", "last free key", 1, tenMinutes)).toBe(0);
    expect(limits.budget("unrelated", "one too many", 1, tenMinutes)).toBe(60);
    expect(check).not.toHaveBeenCalled();
    now = tenMinutes;
    expect(await limits.login(shared, "one", "alder", check)).toEqual({
      wait: 0,
      ok: true,
    });
  });

  it("charges a started verification even on error and releases its slot and lane", async () => {
    const limits = admission(() => 0);
    const release = Promise.withResolvers<boolean>();
    const other = limits.work(() => release.promise);
    try {
      const result = limits.login(shared, "one", "alder", async () => {
        throw new Error("synthetic verifier stopped");
      });
      await expect(result).rejects.toThrow("synthetic verifier stopped");
      expect(limits.budget("login-network", shared, 1, tenMinutes)).toBe(600);
      expect(
        limits.budget("login-user-network", `${shared}:alder`, 1, tenMinutes),
      ).toBe(600);
      expect(await limits.login(shared, "one", "alder", valid)).toEqual({
        wait: 0,
        ok: true,
      });
    } finally {
      release.resolve(true);
      await other;
    }
  });
});

it("lets an HTTP login retry after capacity clears, without bypassing its real account limit", async () => {
  const db = openDatabase(":memory:");
  const now = () => 0;
  const origin = "https://localhost";
  const limits = admission(now);
  // Supply the real limiter with a controlled clock and two holdable slots.
  const setup = vi.spyOn(auth, "admission").mockReturnValueOnce(limits);
  try {
    const app = createApp(db, origin, now);
    const credentials = {
      username: "alder-tree",
      password: "Y7!4fSOcme0R#tVXK@v3cd",
    };
    const send = (path: string, payload: unknown) =>
      app.request(
        origin + "/api/v1/auth/" + path,
        {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        { incoming: { socket: { remoteAddress: "192.0.2.10" } } },
      );
    expect(
      (
        await send("register", {
          ...credentials,
          policy: true,
          permanentUsername: true,
          savedPassword: true,
        })
      ).status,
    ).toBe(201);
    for (let i = 0; i < 14; i++) {
      limits.budget(
        "login-user-network",
        `192.0.2.10:${credentials.username}`,
        15,
        tenMinutes,
      );
    }
    const release = Promise.withResolvers<boolean>();
    const jobs = [
      limits.work(() => release.promise),
      limits.work(() => release.promise),
    ];
    try {
      const busy = await send("login", credentials);
      expect([busy.status, busy.headers.get("Retry-After")]).toEqual([
        429,
        "2",
      ]);
    } finally {
      release.resolve(true);
      await Promise.all(jobs);
    }
    const accepted = await send("login", credentials);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("Set-Cookie")).toContain("__Host-decognito=");
    const limited = await send("login", credentials);
    expect([limited.status, limited.headers.get("Retry-After")]).toEqual([
      429,
      "600",
    ]);
    // Per-request accounting is independent of hashing work and still applies first.
    for (let i = 0; i < 35; i++)
      limits.budget("writes", "192.0.2.10", 35, 60_000);
    const rateLimited = await send("login", credentials);
    expect([
      rateLimited.status,
      rateLimited.headers.get("Retry-After"),
    ]).toEqual([429, "60"]);
  } finally {
    setup.mockRestore();
    db.close();
  }
});
