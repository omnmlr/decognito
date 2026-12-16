import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { recoverUnknownPrivateDevice } from "../scripts/recover-private-device.ts";

it("settles only the original quarantined generation on positive exact delete", async () => {
  using store = new DatabaseSync(":memory:");
  store.exec(`CREATE TABLE slots (
    generation TEXT PRIMARY KEY, userId TEXT, deviceId TEXT, state TEXT,
    bearer TEXT, curve25519 TEXT, ed25519 TEXT
  ) STRICT;`);
  const generation = randomUUID();
  const unrelated = randomUUID();
  const first = {
    generation,
    userId: "@dc_" + "a".repeat(32) + ":test.invalid",
    deviceId: "D" + "a".repeat(32),
  };
  const insert = store.prepare(
    "INSERT INTO slots VALUES(?,?,?,?,NULL,NULL,NULL)",
  );
  insert.run(generation, first.userId, first.deviceId, "unknown");
  insert.run(
    unrelated,
    "@dc_" + "b".repeat(32) + ":test.invalid",
    "D" + "b".repeat(32),
    "active",
  );
  const state = (id: string) =>
    store.prepare("SELECT state FROM slots WHERE generation=?").get(id)?.state;
  let calls = 0;
  const confirmed = async (target: object) => {
    calls++;
    expect(target).toEqual(first);
    expect(store.isTransaction).toBe(true);
    return true;
  };
  expect(
    await recoverUnknownPrivateDevice(
      store,
      unrelated,
      "test.invalid",
      confirmed,
    ),
  ).toBe("not-unknown");
  expect(calls).toBe(0);
  expect(
    await recoverUnknownPrivateDevice(
      store,
      generation,
      "test.invalid",
      async () => false,
    ),
  ).toBe("unconfirmed");
  expect(
    await recoverUnknownPrivateDevice(
      store,
      generation,
      "test.invalid",
      async () => {
        throw Error("no positive receipt");
      },
    ),
  ).toBe("unconfirmed");
  expect(state(generation)).toBe("unknown");
  expect(store.isTransaction).toBe(false);
  expect(
    await recoverUnknownPrivateDevice(
      store,
      generation,
      "test.invalid",
      confirmed,
    ),
  ).toBe("revoked");
  expect(state(generation)).toBe("revoked");
  expect(state(unrelated)).toBe("active");
  expect(
    await recoverUnknownPrivateDevice(
      store,
      generation,
      "test.invalid",
      confirmed,
    ),
  ).toBe("not-unknown");
  expect(calls).toBe(1);
});
