import { createHash, randomBytes } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { mkdtempDisposableSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reservedNames } from "../src/usernames.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions, verifyPassword } from "../server/auth.ts";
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
    for (const version of [0, -1, 3, 4.5, 10, Number.NaN, 0x80000000])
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

  it.each([4, 5, 6, 7, 8, 9])(
    "checks the published v%i layout independently of the authorized content",
    (version) => {
      for (let v = 5; v <= version; v++) {
        source.exec(
          readFileSync(
            new URL(`../server/migrations/00${v}.sql`, import.meta.url),
            "utf8",
          ),
        );
        source.exec(`PRAGMA user_version = ${v}`);
      }
      source.exec(`
        INSERT INTO identities(id, username, created_at) VALUES ('fixture','fernwood',1);
        INSERT INTO sessions VALUES ('test','test','fixture',1,10);
        ANALYZE;
      `);
      const valid = source.serialize();
      using stage = openRecoveryRehearsal(
        valid,
        version,
        () => witness(valid),
        () => time,
      );
      expect(stage.prepare("SELECT 1 FROM sessions").get()).toBeUndefined();
      expect(digest(source.serialize())).toBe(digest(valid));

      // An unreviewed index change needn't affect version, constraints or rows.
      source.exec(`
        DROP INDEX sessions_expiry;
        CREATE INDEX sessions_expiry ON sessions(expires_at, id);
      `);
      expect(
        source.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      const changed = source.serialize();
      const read = vi.fn(() => witness(changed));
      expect(() =>
        openRecoveryRehearsal(changed, version, read, () => time),
      ).toThrow(/schema/);
      expect(read).toHaveBeenCalledTimes(1);
      expect(digest(source.serialize())).toBe(digest(changed));
    },
  );

  it("requires a separately reviewed layout even when the expected and stored version agree", () => {
    source.exec("PRAGMA user_version = 10");
    const bytes = source.serialize();
    const read = vi.fn(() => witness(bytes));
    expect(() => openRecoveryRehearsal(bytes, 10, read, () => time)).toThrow(
      /explicitly reviewed/,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["posts_search", "replies_search"] as const)(
    "requires %s to agree with the source rows; it never rebuilds a missing index",
    (index) => {
      source.exec(`
        INSERT INTO identities(id, username, created_at) VALUES ('a','stone-elm',1);
        INSERT INTO posts(id, author, title, body, type, created_at)
          VALUES ('p','a','Cypress','Woods','Question',2);
        INSERT INTO replies(id, post, author, body, created_at)
          VALUES ('r','p','a','Sycamore',3);
      `);
      const valid = source.serialize();
      using stage = rehearse(valid, () => witness(valid));
      expect(
        stage.prepare("SELECT rowid FROM posts_search('Cypress')").all(),
      ).toHaveLength(1);
      expect(
        stage.prepare("SELECT rowid FROM replies_search('Sycamore')").all(),
      ).toHaveLength(1);

      // Model an incomplete search import on this disposable legacy fixture.
      source.exec(`INSERT INTO ${index}(${index}) VALUES ('delete-all')`);
      const missing = source.serialize();
      expect(() => rehearse(missing, () => witness(missing))).toThrow(
        /search index integrity/,
      );
      expect(digest(source.serialize())).toBe(digest(missing));
    },
  );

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
  const approvedAppVersions: readonly number[] = [4, 5, 6, 7, 8, 9];
  const approved = approvedAppVersions.find(
    (v) => v === applicationSchemaVersion,
  );
  it.skipIf(approved !== 9)(
    "stages the committed posts and saved choice from an online v9 WAL backup, not a pending edit",
    async () => {
      using dir = mkdtempDisposableSync(
        join(tmpdir(), "decognito-wal-rehearsal-"),
      );
      const path = join(dir.path, "live.db");
      using writer = openDatabase(path);
      using reader = new DatabaseSync(path, { readOnly: true });
      const origin = "https://localhost";
      const app = createApp(writer, origin, () => time);
      writer.exec(
        "PRAGMA wal_autocheckpoint = 0; INSERT INTO identities (id,username,created_at) VALUES ('elm','stone-elm',1)",
      );
      const cookie =
        "__Host-decognito=" + sessions(writer, true, () => time).create("elm");
      const write = (path: string, method: string, data?: unknown) =>
        app.request(origin + "/api/v1/posts" + path, {
          method,
          headers: {
            Origin: origin,
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: data === undefined ? null : JSON.stringify(data),
        });
      async function publishAndSave(title: string) {
        const published = await write("", "POST", {
          title,
          body: "Synthetic backup fixture.",
          context: "",
          type: "Discussion",
          channels: ["life"],
        });
        expect(published.status).toBe(201);
        const { id } = (await published.json()) as { id: string };
        expect(
          (await write(`/${id}/preferences`, "PUT", { saved: true })).status,
        ).toBe(200);
        return id;
      }
      async function capture(name: string) {
        const target = join(dir.path, name);
        await backup(reader, target);
        // Convert the *offline backup*, never the live source, to the input format.
        {
          using copy = new DatabaseSync(target);
          expect(
            copy.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode,
          ).toBe("delete");
        }
        return readFileSync(target);
      }
      const removed = await publishAndSave("Previous discussion");
      expect(writer.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()).toEqual({
        busy: 0,
        log: 0,
        checkpointed: 0,
      });
      const baseFileHash = digest(readFileSync(path));
      const previous = await capture("previous.db");
      expect((await write("/" + removed, "DELETE")).status).toBe(200);
      const kept = await publishAndSave("Current discussion");

      // A raw main-file copy would still be the old logical point.
      expect(statSync(path + "-wal").size).toBeGreaterThan(32);
      expect(digest(readFileSync(path))).toBe(baseFileHash);
      writer.exec("BEGIN IMMEDIATE");
      expect(
        writer
          .prepare("UPDATE posts SET title = 'Uncommitted edit' WHERE id = ?")
          .run(kept).changes,
      ).toBe(1);
      expect(
        writer.prepare("SELECT title FROM posts WHERE id = ?").get(kept)?.title,
      ).toBe("Uncommitted edit");
      const current = await capture("current.db");
      writer.exec("ROLLBACK");

      const oldPoint = witness(previous);
      const currentPoint = witness(current, 2);
      const inspect = (image: Uint8Array, point: CurrentRecoveryPoint) =>
        openRecoveryRehearsal(
          image,
          9,
          () => point,
          () => time,
        );
      const preferences = (db: DatabaseSync) =>
        db
          .prepare("SELECT identity_id,post,saved,muted FROM post_settings")
          .all();
      {
        using earlier = inspect(previous, oldPoint);
        expect(preferences(earlier)).toEqual([
          { identity_id: "elm", post: removed, saved: 1, muted: 0 },
        ]);
      }
      expect(() => inspect(previous, currentPoint)).toThrow(/does not match/);
      expect(() => inspect(current, oldPoint)).toThrow(/does not match/);
      using stage = inspect(current, currentPoint);
      const restored = createApp(stage, origin, () => time);
      const guestRead = (id: string) =>
        restored.request(origin + "/api/v1/posts/" + id);
      expect((await guestRead(removed)).status).toBe(404);
      const survivor = await guestRead(kept);
      expect(survivor.status).toBe(200);
      expect((await survivor.json()).post).toMatchObject({
        id: kept,
        title: "Current discussion",
        saved: false,
      });
      expect(preferences(stage)).toEqual([
        { identity_id: "elm", post: kept, saved: 1, muted: 0 },
      ]);
    },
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
      if (approved >= 7) {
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
        if (approved >= 7) {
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
