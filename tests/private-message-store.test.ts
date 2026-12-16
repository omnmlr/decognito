import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { Viewer } from "../server/auth.ts";
import { openDatabase, transaction } from "../server/db.ts";
import { makePrivateMessageStore } from "../server/private-message-store.ts";
import { createApp } from "../server/app.ts";
import { runAdmittedPrivateRelay } from "../server/private-messages.ts";

const dirs: string[] = [];
const files = () => {
  const dir = mkdtempSync(join(tmpdir(), "decognito-private-tests-"));
  dirs.push(dir);
  return {
    ordinary: join(dir, "ordinary.sqlite"),
    private: join(dir, "private.sqlite"),
  };
};
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function seed(
  db: ReturnType<typeof openDatabase>,
  username: string,
  time: number,
): Viewer {
  const id = randomUUID(),
    session = randomUUID();
  db.prepare(
    "INSERT INTO identities(id,username,password,created_at) VALUES (?,?,?,?)",
  ).run(id, username, "unused-test-secret", time);
  db.prepare(
    "INSERT INTO sessions(id,identity_id,digest,created_at,expires_at) VALUES (?,?,?,?,?)",
  ).run(session, id, randomUUID(), time, time + 10 * 86_400_000);
  return { id, session, username, bio: "", feedEnabled: true };
}

describe("private messaging is isolated from public operation", () => {
  it("keeps all private routes off by default", async () => {
    const db = openDatabase(":memory:");
    try {
      const app = createApp(db, "https://example.invalid");
      const status = await app.request("/api/v1/private/messages/status");
      expect(await status.json()).toEqual({ enabled: false });
      expect(status.headers.get("cache-control")).toBe("no-store");
      expect(
        (await app.request("/api/v1/private/messages/mailbox")).status,
      ).toBe(404);
      expect(
        (await (await app.request("/api/v1/status")).json()).registrationOpen,
      ).toBe(false);
    } finally {
      db.close();
    }
  });

  it("persists exact admission, leaves bearer and messages outside main, and denies old ciphertext after expiry", () => {
    const f = files();
    let wall = 1_000_000;
    const db = openDatabase(f.ordinary);
    try {
      const a = seed(db, "alice-north", wall),
        b = seed(db, "baker-north", wall);
      const s = makePrivateMessageStore(
        db,
        f.private,
        "test.invalid",
        () => wall,
      );
      const at = <T>(fn: (t: number) => T) =>
        transaction(db, () => fn(s.current()));
      const active = (viewer: Viewer, i: string) => {
        const reserved = at((t) => s.reserve(viewer, t))!;
        at((t) => s.settleIssue(reserved, "fixture-only", t));
        const pins = { curve25519: i.repeat(43), ed25519: "c".repeat(43) };
        expect(at((t) => s.reservePins(reserved, pins, t))).toBe(true);
        expect(
          at((t) =>
            s.reservePins(reserved, { ...pins, curve25519: "D".repeat(43) }, t),
          ),
        ).toBe(false);
        at((t) => s.confirm(reserved, pins, t));
        return at((t) => s.mine(viewer, t))!;
      };
      const first = active(a, "A"),
        second = active(b, "B");
      const id = at((t) => s.request(a, b.username, t))!;
      const retry = randomUUID();
      const batch = {
        eventType: "m.room.encrypted",
        batch: [
          {
            userId: second.userId,
            deviceId: second.deviceId,
            payload: {
              algorithm: "m.olm.v1.curve25519-aes-sha2",
              sender_key: first.curve25519,
              ciphertext: { [second.curve25519!]: { type: 0, body: "QQ==" } },
            },
          },
        ],
      };
      expect(at((t) => s.send(a, id, retry, batch, t))).toBeUndefined();
      expect(at((t) => s.admitAccept(b, id, t))).toBeDefined();
      expect(
        at(() => s.noteRoom(id, "!isolated:test.invalid", first, second)),
      ).toBe(true);
      expect(
        at((t) => s.settleAccept(b, id, "!isolated:test.invalid", t)),
      ).toBe(false);
      expect(
        at((t) =>
          s.beginRoomInvite(b, id, "!isolated:test.invalid", first, second, t),
        ),
      ).toBe(true);
      expect(
        at((t) =>
          s.beginRoomInvite(b, id, "!isolated:test.invalid", first, second, t),
        ),
      ).toBe(false);
      expect(
        at((t) =>
          s.canJoinRoom(b, id, "!isolated:test.invalid", first, second, t),
        ),
      ).toBe(true);
      expect(
        at((t) => s.settleAccept(b, id, "!isolated:test.invalid", t)),
      ).toBe(true);
      const sent = at((t) => s.send(a, id, retry, batch, t));
      expect(sent).toBeTruthy();
      expect(at((t) => s.send(a, id, retry, batch, t))).toEqual(sent);
      expect(at((t) => s.mailbox(a, t))).toEqual([]);
      expect(at((t) => s.mailbox(b, t))).toHaveLength(1);
      const entries = at((t) => s.mailbox(b, t));
      expect(entries[0]?.messageId).toBe(retry);
      at((t) => s.acknowledge(b, [sent!.id], t));
      expect(at((t) => s.mailbox(b, t))).toEqual([]);
      expect(at((t) => s.send(a, id, retry, batch, t))).toEqual(sent);
      expect(at((t) => s.mailbox(b, t))).toEqual([]);
      const later = at((t) => s.send(a, id, randomUUID(), batch, t))!;
      expect(at((t) => s.mailbox(b, t))).toHaveLength(1);
      wall = later.expiresAt;
      expect(at((t) => s.mailbox(b, t))).toEqual([]);
      expect(at((t) => s.sweep(t))).toEqual([]);
      expect(
        db.prepare("SELECT count(*) AS n FROM private_dm.queue").get()?.n,
      ).toBe(0);
      wall -= 1;
      expect(at((t) => s.mailbox(b, t))).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT name FROM main.sqlite_master WHERE name IN ('queue','slots','pairs')",
          )
          .all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("quarantines uncertain exact pairing and replays known tracking-room cleanup after restart", () => {
    const f = files();
    const wall = 3_000_000;
    let db = openDatabase(f.ordinary);
    try {
      const a = seed(db, "alice-river", wall),
        b = seed(db, "baker-river", wall),
        c = seed(db, "cloud-river", wall);
      let s = makePrivateMessageStore(
        db,
        f.private,
        "test.invalid",
        () => wall,
      );
      const at = <T>(fn: (t: number) => T) =>
        transaction(db, () => fn(s.current()));
      const active = [a, b, c].map((who, i) => {
        const enrolled = at((t) => s.reserve(who, t))!;
        const pins = {
          curve25519: ["A", "B", "C"][i]!.repeat(43),
          ed25519: "c".repeat(43),
        };
        at((t) => s.settleIssue(enrolled, "fixture-only", t));
        expect(at((t) => s.reservePins(enrolled, pins, t))).toBe(true);
        return at((t) => s.confirm(enrolled, pins, t))!;
      });
      const maybeRoom = at((t) => s.request(a, b.username, t))!;
      expect(at((t) => s.admitAccept(b, maybeRoom, t))).toBeDefined();
      const known = at((t) => s.request(a, c.username, t))!;
      expect(at((t) => s.admitAccept(c, known, t))).toBeDefined();
      expect(
        at(() =>
          s.noteRoom(known, "!known:test.invalid", active[0]!, active[2]!),
        ),
      ).toBe(true);
      db.close();
      db = openDatabase(f.ordinary);
      s = makePrivateMessageStore(db, f.private, "test.invalid", () => wall);
      expect(at((t) => s.reconciliation(a, t))).toBe(1);
      expect(at((t) => s.reconciliation(b, t))).toBe(1);
      expect(at((t) => s.reconciliation(c, t))).toBe(0);
      expect(at((t) => s.request(a, b.username, t))).toBeUndefined();
      expect(at((t) => s.readPairs(a, t))).toEqual([]);
      expect(s.cleanupRooms()).toEqual([
        {
          roomId: "!known:test.invalid",
          first: active[0]!.userId,
          second: active[0]!.userId,
        },
      ]);
      at(() => s.finishRoom("!known:test.invalid"));
      expect(s.cleanupRooms()).toEqual([]);

      const withdrawn = at((t) => s.request(a, c.username, t))!;
      const roomId = "!pending-invite:test.invalid";
      expect(at((t) => s.admitAccept(c, withdrawn, t))).toBeDefined();
      const first = active[0]!;
      const second = active[2]!;
      expect(at(() => s.noteRoom(withdrawn, roomId, first, second))).toBe(true);
      expect(
        at((t) => s.beginRoomInvite(c, withdrawn, roomId, first, second, t)),
      ).toBe(true);
      expect(at((t) => s.withdraw(a, withdrawn, t))).toBe(true);
      expect(
        at((t) => s.canJoinRoom(c, withdrawn, roomId, first, second, t)),
      ).toBe(false);
      db.close();
      db = openDatabase(f.ordinary);
      s = makePrivateMessageStore(db, f.private, "test.invalid", () => wall);
      expect(s.cleanupRooms()).toEqual([
        { roomId, first: first.userId, second: second.userId },
      ]);
    } finally {
      db.close();
    }
  });

  it("does not reserve a durable pair attempt on definite local relay saturation", async () => {
    let admitted = 0,
      dispatched = 0,
      released = 0;
    const admit = () => {
      admitted++;
      return { id: "test-attempt" };
    };
    const dispatch = async () => {
      dispatched++;
      throw Error("synthetic lost reply after dispatch");
    };
    expect(
      await runAdmittedPrivateRelay(() => undefined, admit, dispatch),
    ).toEqual({ state: "busy" });
    expect([admitted, dispatched, released]).toEqual([0, 0, 0]);
    expect(
      await runAdmittedPrivateRelay(
        () => () => {
          released++;
        },
        admit,
        dispatch,
      ),
    ).toEqual({ state: "dispatched", result: undefined });
    expect([admitted, dispatched, released]).toEqual([1, 1, 1]);
  });

  it("preserves unresolved issuance quarantine after restart", () => {
    const f = files();
    const time = 2_000_000;
    let db = openDatabase(f.ordinary);
    try {
      const a = seed(db, "alice-north", time);
      let s = makePrivateMessageStore(
        db,
        f.private,
        "test.invalid",
        () => time,
      );
      expect(transaction(db, () => s.reserve(a, s.current()))?.state).toBe(
        "issuing",
      );
      db.close();
      db = openDatabase(f.ordinary);
      s = makePrivateMessageStore(db, f.private, "test.invalid", () => time);
      expect(s.slot(a.id)?.state).toBe("unknown");
      expect(
        transaction(db, () => s.mine(a, s.current(), true)),
      ).toBeUndefined();
      expect(transaction(db, () => s.reserve(a, s.current()))).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
