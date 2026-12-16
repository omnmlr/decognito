import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import {
  createMessageConsent,
  type MessageDevice,
  type MessageEnrollment,
} from "../server/message-consent.ts";

const origin = "https://decognito.test";
let db: ReturnType<typeof openDatabase>;
let service: ReturnType<typeof createMessageConsent>;
let enrollment: Map<string, MessageEnrollment>;
let cookies: Map<string, string>;
let now: number;
let unavailable: boolean;

beforeEach(() => {
  now = 1000;
  unavailable = false;
  db = openDatabase(":memory:");
  enrollment = new Map();
  cookies = new Map();
  const auth = sessions(db, true, () => now);
  for (const [i, id] of ["alder", "birch", "cedar"].entries()) {
    db.prepare(
      "INSERT INTO identities(id, username, created_at) VALUES (?,?,?)",
    ).run(id, id, now);
    cookies.set(id, "__Host-decognito=" + auth.create(id));
    const [curve, signing] = [i * 2 + 1, i * 2 + 2].map((n) =>
      Buffer.alloc(32, n).toString("base64").replace(/=$/, ""),
    );
    const session = db
      .prepare("SELECT id FROM sessions WHERE identity_id = ?")
      .get(id)?.id;
    if (typeof session !== "string") throw new Error("No session enrolled");
    enrollment.set(id, {
      identity: id,
      session,
      generation: randomUUID(),
      device: {
        userId: "@" + id + ":matrix.test",
        deviceId: id.toUpperCase(),
        curve25519: curve!,
        ed25519: signing!,
      },
    });
  }
  cookies.set(
    "other-alder-session",
    "__Host-decognito=" + auth.create("alder"),
  );
  service = createMessageConsent(db, {
    secure: true,
    now: () => now,
    capacity: 3,
    lifetimeMs: 100,
    currentEnrollment: (id) => {
      if (unavailable) throw new Error("Enrollment unavailable");
      return enrollment.get(id);
    },
  });
});
afterEach(() => db.close());

async function as<T>(actor: string, run: (c: Context) => T): Promise<T> {
  const fixture = new Hono();
  fixture.post("/", (c) => c.json(run(c) as never));
  const headers = new Headers();
  const cookie = cookies.get(actor);
  if (cookie) headers.set("Cookie", cookie);
  const response = await fixture.request(origin, { method: "POST", headers });
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

const device = (actor: string) => enrollment.get(actor)!.device;
const stateUnavailable = { state: "unavailable" };
const request = (actor = "alder") =>
  as(actor, (c) =>
    service.request(c, "birch", device("alder"), device("birch")),
  );
const accept = (id: string, actor = "birch") =>
  as(actor, (c) => service.accept(c, id, device("birch"), device("alder")));
const send = (
  id: string,
  actor = "alder",
  target: MessageDevice = device("birch"),
) => as(actor, (c) => service.permits(c, id, device("alder"), target));
async function begin() {
  const value = await request();
  expect(value.state).toBe("pending");
  if (!("request" in value)) throw new Error("No pending consent");
  return value.request;
}

it("permits only both current sessions and both exact device pins after recipient consent", async () => {
  expect(await request("guest")).toEqual(stateUnavailable);
  expect(await request("other-alder-session")).toEqual(stateUnavailable);
  const id = await begin();
  expect(await request()).toEqual(stateUnavailable);
  expect(await send(id)).toBe(false);
  expect(await accept(id, "alder")).toEqual(stateUnavailable);
  expect(await accept(id, "cedar")).toEqual(stateUnavailable);
  const wrongPin = { ...device("alder"), ed25519: device("cedar").ed25519 };
  expect(
    await as("birch", (c) => service.accept(c, id, device("birch"), wrongPin)),
  ).toEqual(stateUnavailable);
  expect(await accept(id)).toEqual({ state: "accepted", request: id });
  expect(await send(id)).toBe(true);
  expect(await send(id, "other-alder-session")).toBe(false);
  expect(await send(id, "alder", device("cedar"))).toBe(false);
  expect(
    await as("birch", (c) =>
      service.permits(c, id, device("birch"), device("alder")),
    ),
  ).toBe(true);
});

it("invalidates a revoked peer, a changed generation, broker loss, and expiry", async () => {
  const a = await begin();
  await accept(a);
  enrollment.set("birch", {
    ...enrollment.get("birch")!,
    generation: randomUUID(),
  });
  expect(await send(a)).toBe(false);
  const b = await begin();
  await accept(b);
  unavailable = true;
  expect(await send(b)).toBe(false);
  unavailable = false;
  const c = await begin();
  await accept(c);
  now += 100;
  expect(await send(c)).toBe(false);
  const d = await begin();
  await accept(d);
  db.prepare("DELETE FROM sessions WHERE id = ?").run(
    enrollment.get("birch")!.session,
  );
  expect(await send(d)).toBe(false);
});

it("does not inherit consent when a key changes under the same device ID", async () => {
  const a = await begin();
  await accept(a);
  const previous = enrollment.get("birch")!;
  enrollment.set("birch", {
    ...previous,
    device: { ...previous.device, curve25519: device("cedar").curve25519 },
  });
  expect(await send(a)).toBe(false);
  // Re-observing the old value after invalidation does not revive the grant.
  enrollment.set("birch", previous);
  expect(await send(a)).toBe(false);
});

it("supports a recipient decline, a later withdrawal, and permanent invalidation across unblock", async () => {
  const a = await begin();
  expect(await as("birch", (c) => service.withdraw(c, a))).toBe(true);
  expect(await accept(a)).toEqual(stateUnavailable);
  const b = await begin();
  await accept(b);
  expect(await as("alder", (c) => service.withdraw(c, b))).toBe(true);
  expect(await send(b)).toBe(false);
  const c = await begin();
  await accept(c);
  // The production block lifecycle must call the explicit trusted hook
  // even when the blocked state is not observed by a messaging request.
  db.prepare("INSERT INTO blocks VALUES (?,?)").run("birch", "alder");
  service.invalidatePair("birch", "alder");
  expect(await request()).toEqual(stateUnavailable);
  db.prepare("DELETE FROM blocks WHERE owner = ? AND target = ?").run(
    "birch",
    "alder",
  );
  expect(await send(c)).toBe(false);
});

function envelope(sender = "alder", receiver = "birch") {
  const from = device(sender);
  const to = device(receiver);
  return {
    eventType: "m.room.encrypted",
    batch: [
      {
        userId: to.userId,
        deviceId: to.deviceId,
        payload: {
          algorithm: "m.olm.v1.curve25519-aes-sha2",
          sender_key: from.curve25519,
          // This is an inert shape witness, not ciphertext or test credentials.
          ciphertext: { [to.curve25519]: { type: 0, body: "YQ==" } },
        },
      },
    ],
  };
}

it("admits only the one exact Olm v1 envelope after explicit consent and rechecks withdrawal", async () => {
  const id = await begin();
  const checked = (batch: unknown, actor = "alder") =>
    as(actor, (c) => service.admitOlmBatch(c, id, batch) ?? null);
  expect(await checked(envelope())).toBeNull();
  await accept(id);
  const approved = envelope();
  expect(await checked(approved)).toEqual(approved);
  const withMessageId = (messageId: unknown) => ({
    ...approved,
    batch: [
      {
        ...approved.batch[0]!,
        payload: {
          ...approved.batch[0]!.payload,
          "org.matrix.msgid": messageId,
        },
      },
    ],
  });
  const generatedShape = withMessageId("123456789abc4def8123456789abcdef");
  expect(await checked(generatedShape)).toEqual(generatedShape);
  for (const wrong of [0, null, "a".repeat(32), "123abc", "a".repeat(33)]) {
    expect(await checked(withMessageId(wrong))).toBeNull();
  }
  expect(await checked(envelope("birch", "alder"), "birch")).toEqual(
    envelope("birch", "alder"),
  );
  expect(await checked(approved, "other-alder-session")).toBeNull();

  const alternateKey = device("cedar").curve25519;
  const expectedItem = approved.batch[0]!;
  const expectedCiphertext = expectedItem.payload.ciphertext;
  const cases = [
    { ...approved, batch: [] },
    { ...approved, batch: [expectedItem, expectedItem] },
    { ...approved, eventType: "m.room.message" },
    { ...approved, batch: [{ ...expectedItem, deviceId: "*" }] },
    {
      ...approved,
      batch: [
        {
          ...expectedItem,
          payload: { ...expectedItem.payload, sender_key: alternateKey },
        },
      ],
    },
    ...[
      { [alternateKey]: { type: 0, body: "YQ==" } },
      { ...expectedCiphertext, [alternateKey]: { type: 0, body: "YQ==" } },
    ].map((ciphertext) => ({
      ...approved,
      batch: [
        { ...expectedItem, payload: { ...expectedItem.payload, ciphertext } },
      ],
    })),
  ];
  for (const shape of cases) expect(await checked(shape)).toBeNull();

  // The parsed envelope detaches from the input even if the caller later
  // mutates it. The consuming transport must serialize the detached value.
  const detached = await as("alder", (c) => {
    const acceptedBatch = service.admitOlmBatch(c, id, approved);
    expectedItem.deviceId = "later-mutated";
    return acceptedBatch ?? null;
  });
  expect(detached).toEqual(envelope());
  await as("birch", (c) => service.withdraw(c, id));
  expect(await checked(envelope())).toBeNull();
});
