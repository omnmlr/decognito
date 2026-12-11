import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { reservedNames } from "../src/usernames.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { verifyPassword } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import {
  openRecoveryRehearsal,
  type CurrentRecoveryPoint,
} from "../scripts/restore-preflight.ts";

const time = 1_800_000_000_000;
// Advance this only after reviewing each new schema's session and deletion semantics.
const reviewedSchemaVersion = 4;
const rehearse = (
  snapshot: Uint8Array,
  read: () => CurrentRecoveryPoint | null,
  clock = () => time,
) => openRecoveryRehearsal(snapshot, reviewedSchemaVersion, read, clock);
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
function witness(bytes: Uint8Array, generation = 1): CurrentRecoveryPoint {
  return {
    generation,
    snapshotSha256: digest(bytes),
    validFrom: time,
    validUntil: time + 1000,
  };
}
// Use the published legacy migration chain. Never stamp a newer layout as v4.
function legacyFixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of ["001.sql", "002.sql", "003.sql"]) {
    db.exec(
      readFileSync(
        new URL(`../server/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  }
  const reserve = db.prepare(
    "INSERT INTO reserved_username_terms(term) VALUES (?) ON CONFLICT DO NOTHING",
  );
  for (const term of reservedNames) reserve.run(term);
  db.exec("PRAGMA user_version = 4");
  return db;
}
let source: DatabaseSync;
beforeEach(() => {
  source = legacyFixture();
});
afterEach(() => source.close());

describe("offline recovery preflight", () => {
  it("clears sessions in a genuine v4 stage without changing the retired handle or source", () => {
    source.exec(
      "INSERT INTO identities(id, username, created_at) VALUES ('survivor','riverstone',1); INSERT INTO identities(id, username, created_at, deleted_at) VALUES ('retired','tallstone',0,2); INSERT INTO sessions VALUES ('fixture','fixture','survivor',1,3);",
    );
    const bytes = source.serialize();
    const stage = rehearse(bytes, () => witness(bytes));
    try {
      expect(stage.prepare("SELECT 1 FROM sessions").get()).toBeUndefined();
      expect(
        source.prepare("SELECT count(*) AS n FROM sessions").get()?.n,
      ).toBe(1);
      expect(
        stage
          .prepare("SELECT deleted_at FROM identities WHERE id='retired'")
          .get()?.deleted_at,
      ).toBe(2);
    } finally {
      stage.close();
    }
  });
  it("does not admit a snapshot on its matching stale sidecar alone", () => {
    const old = source.serialize();
    const staleSidecar = digest(old);
    source.exec("INSERT INTO metadata VALUES ('committed', 'new')");
    const latest = witness(source.serialize(), 2);
    expect(staleSidecar).toBe(digest(old));
    expect(() => rehearse(old, () => null)).toThrow(/No current/);
    expect(() => rehearse(old, () => latest)).toThrow(/does not match/);
  });

  it.each(["expired", "future", "malformed", "invalid generation"] as const)(
    "refuses a %s independent point even with matching snapshot bytes",
    (kind) => {
      const bytes = source.serialize();
      const p = witness(bytes);
      if (kind === "expired") p.validUntil = time;
      if (kind === "future") p.validFrom = time + 1;
      if (kind === "malformed") p.snapshotSha256 = "";
      if (kind === "invalid generation") p.generation = 0;
      expect(() => rehearse(bytes, () => p)).toThrow(/No current/);
    },
  );

  it("rechecks for authority loss, expiry and supersession before returning the stage", () => {
    const bytes = source.serialize();
    const p = witness(bytes);
    for (const after of [
      null,
      { ...p, generation: 2 },
      { ...p, snapshotSha256: "0".repeat(64) },
    ]) {
      const read = vi
        .fn((): CurrentRecoveryPoint | null => after)
        .mockReturnValueOnce(p);
      expect(() => rehearse(bytes, read)).toThrow();
      expect(read).toHaveBeenCalledTimes(2);
    }
    const clock = vi.fn(() => p.validUntil).mockReturnValueOnce(p.validFrom);
    expect(() => rehearse(bytes, () => p, clock)).toThrow(/No current/);
  });

  it("does not accept unreadable, split/WAL, or unknown-schema input", () => {
    const bad = new Uint8Array(120);
    const wal = source.serialize();
    wal[18] = 2;
    wal[19] = 2;
    source.exec(`PRAGMA user_version = ${reviewedSchemaVersion + 1};`);
    for (const bytes of [new Uint8Array(99), bad, wal, source.serialize()]) {
      expect(() => rehearse(bytes, () => witness(bytes))).toThrow();
    }
  });

  it("requires an explicit positive supported schema version, not the candidate's own version", () => {
    const bytes = source.serialize();
    for (const version of [0, -1, 4.5, Number.NaN, 0x80000000])
      expect(() =>
        openRecoveryRehearsal(
          bytes,
          version,
          () => witness(bytes),
          () => time,
        ),
      ).toThrow(/explicitly reviewed/);
    expect(() =>
      openRecoveryRehearsal(
        bytes,
        reviewedSchemaVersion + 1,
        () => witness(bytes),
        () => time,
      ),
    ).toThrow(/schema/);
  });

  it("rejects a current fixture with broken references before session clearing", () => {
    source.exec(
      "PRAGMA foreign_keys=OFF; INSERT INTO sessions VALUES ('synthetic','synthetic','no-such-identity',0,1); PRAGMA foreign_keys=ON;",
    );
    const bytes = source.serialize();
    expect(() => rehearse(bytes, () => witness(bytes))).toThrow(/integrity/);
  });

  it("rejects a retirement that still carries a password verifier", () => {
    source
      .prepare(
        "INSERT INTO identities(id, username, password, created_at, deleted_at) VALUES (?,?,?,?,?)",
      )
      .run("fixture", "quietfern", "synthetic-verifier", 0, time);
    const bytes = source.serialize();
    expect(() => rehearse(bytes, () => witness(bytes))).toThrow(/credential/);
  });

  it("rejects a v7 snapshot with a retired account's score preference even if its digest and foreign keys match", () => {
    for (const n of ["005", "006", "007"]) {
      source.exec(
        readFileSync(
          new URL(`../server/migrations/${n}.sql`, import.meta.url),
          "utf8",
        ),
      );
    }
    source.exec(
      "PRAGMA user_version = 7; INSERT INTO identities(id, username, created_at, deleted_at) VALUES ('retired', 'tallstone', 0, 2); INSERT INTO hidden_profile_scores VALUES ('retired');",
    );
    expect(source.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
    const bytes = source.serialize();
    expect(() =>
      openRecoveryRehearsal(
        bytes,
        7,
        () => witness(bytes),
        () => time,
      ),
    ).toThrow(/retired profile preference/);
  });

  // Choose expectations from the trusted application's fresh local schema, never from
  // the supplied snapshot. New schema revisions require a separate, explicit review.
  const reference = openDatabase(":memory:");
  const applicationSchemaVersion = reference
    .prepare("PRAGMA user_version")
    .get()?.user_version;
  reference.close();
  const approvedAppVersions: readonly number[] = [4, 5, 6, 7];
  const approved = approvedAppVersions.find(
    (v) => v === applicationSchemaVersion,
  );
  it(
    approved === undefined
      ? `holds unreviewed application schema v${applicationSchemaVersion} offline`
      : `preserves a real API rotation and retirement on v${approved}; no pre-restore session works`,
    async () => {
      source.close();
      source = openDatabase(":memory:");
      if (approved === undefined) {
        const bytes = source.serialize();
        for (const v of approvedAppVersions)
          expect(() =>
            openRecoveryRehearsal(
              bytes,
              v,
              () => witness(bytes),
              () => time,
            ),
          ).toThrow(/schema/);
        return;
      }
      const rehearseCurrent = (
        snapshot: Uint8Array,
        read: () => CurrentRecoveryPoint | null,
      ) => openRecoveryRehearsal(snapshot, approved, read, () => time);
      const origin = "https://localhost";
      const app = createApp(source, origin, () => time);
      const pass = randomBytes(24).toString("base64url");
      const replacement = randomBytes(24).toString("base64url");
      const request = (
        path: string,
        method: string,
        data: unknown,
        cookie = "",
      ) =>
        app.request(origin + "/api/v1" + path, {
          method,
          headers: {
            Origin: origin,
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(data),
        });
      const takeCookie = (r: Response) => {
        const c = r.headers
          .getSetCookie()
          .find((value) => value.startsWith("__Host-decognito="))
          ?.split(";")[0];
        if (!c) throw new Error("Missing synthetic session");
        return c;
      };
      async function register(username: string) {
        const result = await request("/auth/register", "POST", {
          username,
          password: pass,
          policy: true,
          permanentUsername: true,
          savedPassword: true,
        });
        expect(result.status).toBe(201);
        return takeCookie(result);
      }
      const original = await register("quietfern");
      const retiring = await register("mossridge");
      const otherSurvivor = await register("driftwood");
      if (approved === 7) {
        const beforeHide = source.serialize();
        for (const owner of [original, retiring]) {
          const set = await request(
            "/me/profile-privacy",
            "PUT",
            { hideScore: true },
            owner,
          );
          expect(set.status).toBe(200);
          expect(await set.json()).toEqual({ hideScore: true });
        }
        expect(
          source
            .prepare("SELECT count(*) AS n FROM hidden_profile_scores")
            .get()?.n,
        ).toBe(2);
        const afterHide = witness(source.serialize(), 2);
        expect(() => rehearseCurrent(beforeHide, () => afterHide)).toThrow(
          /does not match/,
        );
      }
      const posted = await request(
        "/posts",
        "POST",
        {
          title: "A quiet observation",
          body: "Only a synthetic recovery fixture.",
          context: "",
          type: "Discussion",
          channels: ["life"],
        },
        retiring,
      );
      expect(posted.status).toBe(201);
      const { id: deletedPost } = (await posted.json()) as { id: string };
      expect(
        source.prepare("SELECT 1 FROM posts WHERE id=?").get(deletedPost),
      ).toBeDefined();
      const beforeRotation = source.serialize();
      const rotated = await request(
        "/me/password",
        "PUT",
        { current: pass, next: replacement },
        original,
      );
      expect(rotated.status).toBe(200);
      const activeCookie = takeCookie(rotated);
      const beforeRetirement = source.serialize();
      expect(
        (await request("/me", "DELETE", { password: pass }, retiring)).status,
      ).toBe(200);
      const current = source.serialize();
      const p = witness(current, 3);
      for (const old of [beforeRotation, beforeRetirement]) {
        expect(() => rehearseCurrent(old, () => p)).toThrow(/does not match/);
      }
      const stage = rehearseCurrent(current, () => p);
      try {
        const restored = createApp(stage, origin, () => time);
        const me = async (a: typeof restored, cookie: string) => {
          const r = await a.request(origin + "/api/v1/me", {
            headers: { Cookie: cookie },
          });
          expect(r.status).toBe(200);
          return (await r.json()) as { account: { username: string } | null };
        };
        expect((await me(app, activeCookie)).account?.username).toBe(
          "quietfern",
        );
        for (const cookie of [original, retiring, activeCookie, otherSurvivor])
          expect((await me(restored, cookie)).account).toBeNull();
        expect(
          stage.prepare("SELECT count(*) AS n FROM sessions").get()?.n,
        ).toBe(0);
        expect(
          source.prepare("SELECT count(*) AS n FROM sessions").get()?.n,
        ).toBe(2);
        expect(
          stage.prepare("SELECT 1 FROM posts WHERE id=?").get(deletedPost),
        ).toBeUndefined();
        if (approved === 7) {
          const hidden = stage
            .prepare(
              "SELECT u.username FROM hidden_profile_scores h JOIN identities u ON u.id=h.identity_id",
            )
            .all();
          expect(hidden).toEqual([{ username: "quietfern" }]);
          const survivor = await restored.request(
            origin + "/api/v1/people/quietfern",
          );
          expect(survivor.status).toBe(200);
          expect((await survivor.json()).person.upvotes).toBeNull();
          const unaffected = await restored.request(
            origin + "/api/v1/people/driftwood",
          );
          expect(unaffected.status).toBe(200);
          expect((await unaffected.json()).person.upvotes).toBe(1);
          expect(
            (await restored.request(origin + "/api/v1/people/mossridge"))
              .status,
          ).toBe(404);
        }
        const hash = stage
          .prepare("SELECT password FROM identities WHERE username='quietfern'")
          .get()?.password as string;
        expect(await verifyPassword(hash, pass)).toBe(false);
        expect(await verifyPassword(hash, replacement)).toBe(true);
        expect(
          stage
            .prepare(
              "SELECT password, deleted_at FROM identities WHERE username='mossridge'",
            )
            .get(),
        ).toEqual({ password: null, deleted_at: time });
        expect(() => stage.exec("DELETE FROM sessions")).toThrow();
        expect(digest(source.serialize())).toBe(p.snapshotSha256);
      } finally {
        stage.close();
      }
    },
    15_000,
  );
});
