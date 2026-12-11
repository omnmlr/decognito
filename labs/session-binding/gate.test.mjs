import assert from "node:assert/strict";
import test from "node:test";
import { openFixture } from "./app-fixture.mjs";
import { makePairGate, readAppSession } from "./gate.mjs";
const matrix = "http://127.0.0.1:9899";
test("live Decognito account and session gate; synthetic whoami only", async (t) => {
  const fixture = await openFixture();
  t.after(() => fixture.close());
  const rows = ["a", "b"].map((slot) => ({
    slot,
    ...fixture.binding(slot),
    mxid: "@m" + slot + ":private.local",
    device: "device" + slot,
  }));
  const params = {
    appOrigin: fixture.origin,
    matrixOrigin: matrix,
    bindings: rows,
  };
  const gate = makePairGate(params);
  const attempts = [];
  const ctx = (slot) => ({
    cookie: fixture.cookie(slot),
    readMatrixWhoami: async (origin) => ({
      origin,
      user_id: "@m" + slot + ":private.local",
      device_id: "device" + slot,
      is_guest: false,
    }),
  });
  const op = (label) => () => {
    attempts.push(label);
    return "permitted";
  };
  const denied = (f) =>
    assert.rejects(f, /private fixture binding unavailable/);
  await t.test("accepts independently signed-in matching pairs", async () => {
    assert.equal(await gate("a", ctx("a"), op("A")), "permitted");
    assert.equal(await gate("b", ctx("b"), op("B")), "permitted");
    assert.notEqual(rows[0].id, rows[1].id);
    assert.notEqual(rows[0].session, rows[1].session);
  });
  await t.test(
    "rejects normal account switches and mismatched Matrix or app device sessions",
    async () => {
      await denied(() => gate("a", ctx("b"), op("no")));
      await denied(() =>
        gate("a", { ...ctx("b"), cookie: fixture.cookie("a") }, op("no")),
      );
      await denied(() =>
        gate("a", { ...ctx("a"), cookie: undefined }, op("no")),
      );
      const extra = await fixture.relogin("a");
      assert.equal(
        (await readAppSession(fixture.origin, extra)).id,
        rows[0].id,
      );
      await denied(() => gate("a", { ...ctx("a"), cookie: extra }, op("no")));
      for (const fields of [
        { is_guest: true },
        { is_guest: "unexpected" },
        { user_id: "wrong" },
        { device_id: "new" },
        { device_id: undefined },
        { origin: "http://localhost:3000" },
      ])
        await denied(() =>
          gate(
            "a",
            {
              ...ctx("a"),
              readMatrixWhoami: async () => ({
                ...(await ctx("a").readMatrixWhoami(matrix)),
                ...fields,
              }),
            },
            op("no"),
          ),
        );
      await denied(() =>
        gate(
          "a",
          {
            ...ctx("a"),
            readMatrixWhoami: async () => {
              throw Error("offline");
            },
          },
          op("no"),
        ),
      );
    },
  );
  await t.test(
    "stops after remote Decognito session revocation, without affecting B",
    async () => {
      await denied(() =>
        gate(
          "a",
          {
            ...ctx("a"),
            readMatrixWhoami: async (origin) => {
              await fixture.revoke("a");
              return ctx("a").readMatrixWhoami(origin);
            },
          },
          op("no"),
        ),
      );
      assert.equal(
        await readAppSession(fixture.origin, fixture.cookie("a")),
        null,
      );
      await denied(() => gate("a", ctx("a"), op("no")));
      assert.equal(
        await gate("b", ctx("b"), op("B still active")),
        "permitted",
      );
    },
  );
  await t.test(
    "stops after logout without automatically re-binding to another valid login",
    async () => {
      await fixture.logout("b");
      assert.equal(
        await readAppSession(fixture.origin, fixture.cookie("b")),
        null,
      );
      await denied(() => gate("b", ctx("b"), op("no")));
      await denied(async () =>
        gate(
          "b",
          { ...ctx("b"), cookie: await fixture.relogin("b") },
          op("no"),
        ),
      );
      assert.deepEqual(attempts, ["A", "B", "B still active"]);
    },
  );
  await t.test(
    "rejects non-loopback origins, same cookie host and duplicate bindings",
    () => {
      for (const override of [
        { appOrigin: "https://example.test" },
        { matrixOrigin: "http://localhost:4000" },
        { matrixOrigin: "http://127.0.0.1/path" },
        { bindings: [rows[0], rows[0]] },
        { bindings: [rows[0], { ...rows[1], mxid: rows[0].mxid }] },
      ])
        assert.throws(
          () => makePairGate({ ...params, ...override }),
          /private fixture binding unavailable/,
        );
    },
  );
});
