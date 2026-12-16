// Fixed synthetic v9 exercise. No CLI paths, remote witness, installation or server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  openRecoveryRehearsal,
  type CurrentRecoveryPoint,
} from "../../scripts/restore-preflight.ts";
import { createApp } from "../../server/app.ts";
import { verifyPassword } from "../../server/auth.ts";
import { openDatabase } from "../../server/db.ts";

assert.equal(
  process.platform,
  "linux",
  "The capture CLI requires a POSIX Linux fixture",
);
assert.equal(process.argv.length, 2, "This fixture accepts no arguments");
const run = promisify(execFile);
const captureCli = fileURLToPath(
  new URL("../../scripts/capture-sqlite.ts", import.meta.url),
);
const schemaVersion = 9;
const origin = "https://localhost";
const now = 1_800_000_000_000;
const clock = () => now;
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
type App = ReturnType<typeof createApp>;

async function api(
  app: App,
  path: string,
  verb = "GET",
  cookie = "",
  data?: object,
) {
  return app.request(origin + "/api/v1" + path, {
    method: verb,
    headers: {
      Origin: origin,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}

async function register(app: App, username: string) {
  const password = randomBytes(24).toString("base64url");
  const r = await api(app, "/auth/register", "POST", "", {
    username,
    password,
    policy: true,
    permanentUsername: true,
    savedPassword: true,
  });
  assert.equal(r.status, 201);
  const cookie = r.headers
    .getSetCookie()
    .find((s) => s.startsWith("__Host-decognito="))
    ?.split(";")[0];
  assert.ok(cookie, "Expected a session for the synthetic identity");
  return { cookie, password };
}

async function owner(app: App, cookie: string): Promise<string | null> {
  const r = await api(app, "/me", "GET", cookie);
  assert.equal(r.status, 200);
  return (await r.json()).account?.username ?? null;
}

function countSessions(db: DatabaseSync) {
  return db.prepare("SELECT count(*) AS n FROM sessions").get()?.n;
}

async function exercise() {
  using root = mkdtempDisposableSync(join(tmpdir(), "decognito-roundtrip-"));
  assert.equal(lstatSync(root.path).mode & 0o777, 0o700);
  const src = join(root.path, "synthetic-source");
  const inspections = join(root.path, "disposable-stages");
  for (const dir of [src, inspections]) {
    mkdirSync(dir, { mode: 0o700 });
    assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  }
  const live = join(src, "source.sqlite");
  closeSync(openSync(live, "wx", 0o600));
  using db = openDatabase(live);
  assert.equal(
    db.prepare("PRAGMA user_version").get()?.user_version,
    schemaVersion,
  );
  db.exec("PRAGMA wal_autocheckpoint=0");
  const liveApp = createApp(db, origin, clock);
  const survivor = await register(liveApp, "elmtrail");
  const retiring = await register(liveApp, "fernpath");
  for (const member of [survivor, retiring]) {
    assert.equal(
      (
        await api(liveApp, "/me/profile-privacy", "PUT", member.cookie, {
          hideScore: true,
        })
      ).status,
      200,
    );
  }

  async function capture(label: "before" | "current") {
    const dest = join(root.path, label);
    mkdirSync(dest, { mode: 0o700 });
    const { stdout, stderr } = await run(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        captureCli,
        "--capture",
        live,
        dest,
      ],
      { timeout: 15_000 },
    );
    assert.equal(stderr, "");
    assert.match(stdout, /Verified unpromoted candidate created/);
    assert.deepEqual(readdirSync(dest), ["candidate.sqlite"]);
    const file = join(dest, "candidate.sqlite");
    const st = lstatSync(file);
    assert.equal(st.mode & 0o777, 0o600);
    assert.ok(st.size > 100 && st.size <= 16 * 1024 * 1024);
    return { file, bytes: readFileSync(file) };
  }

  for (const [member, target] of [
    [survivor, "fernpath"],
    [retiring, "elmtrail"],
  ] as const) {
    assert.equal(
      (
        await api(liveApp, `/people/${target}/reports`, "POST", member.cookie, {
          reason: "Synthetic evidence for the recovery rehearsal.",
        })
      ).status,
      201,
    );
  }
  const subjectCount = (source: DatabaseSync) =>
    source.prepare("SELECT count(*) AS n FROM moderation_subject_reports").get()
      ?.n;
  assert.equal(subjectCount(db), 2);
  const older = await capture("before");
  {
    using oldCapture = new DatabaseSync(older.file, {
      readOnly: true,
      allowExtension: false,
    });
    assert.equal(subjectCount(oldCapture), 2);
  }
  assert.equal(await owner(liveApp, retiring.cookie), "fernpath");
  assert.equal(
    (
      await api(liveApp, "/me", "DELETE", retiring.cookie, {
        password: retiring.password,
      })
    ).status,
    200,
  );
  assert.equal(await owner(liveApp, retiring.cookie), null);
  assert.equal(subjectCount(db), 0);
  assert.equal(await owner(liveApp, survivor.cookie), "elmtrail");
  const sourceLayout = () => {
    const entries = readdirSync(src).sort();
    assert.deepEqual(entries, [
      "source.sqlite",
      "source.sqlite-shm",
      "source.sqlite-wal",
    ]);
    for (const name of entries)
      assert.equal(lstatSync(join(src, name)).mode & 0o777, 0o600);
  };
  sourceLayout();
  // A reader can update SQLite's WAL-index bookkeeping. Compare database and WAL
  // bytes, not SHM bytes; separately check sidecar membership and permissions.
  const sourceDigest = () =>
    [live, live + "-wal"].map((p) => sha(readFileSync(p)));
  const unchanged = sourceDigest();
  const current = await capture("current");
  const olderHash = sha(older.bytes);
  const currentHash = sha(current.bytes);
  assert.notEqual(olderHash, currentHash);
  // This simulated authority is deliberately set by the fixture driver, not by
  // a sidecar, source mtime or an algorithm in the stage. Not a real trust service.
  const grant: CurrentRecoveryPoint = {
    generation: 2,
    snapshotSha256: currentHash,
    validFrom: now - 1,
    validUntil: now + 60_000,
  };
  let checksRun = 0;
  let written = 0;
  let reopened = 0;
  let stageSize = 0;
  const scratchNames: string[] = [];
  async function inspect(
    bytes: Uint8Array,
    read: () => CurrentRecoveryPoint | null,
  ) {
    using trial = mkdtempDisposableSync(join(inspections, "trial-"));
    assert.equal(lstatSync(trial.path).mode & 0o777, 0o700);
    const file = join(trial.path, "observation.sqlite");
    scratchNames.push(file);
    // Record one generation across the asynchronous SQLite copy. The stock
    // preflight still checks the reader's digest, validity and currentness.
    let generation: number | undefined;
    const pinnedReader = () => {
      const p = read();
      if (p && generation !== undefined && p.generation !== generation)
        return null;
      if (p) generation = p.generation;
      return p;
    };
    {
      using stage = openRecoveryRehearsal(
        bytes,
        schemaVersion,
        pinnedReader,
        clock,
      );
      assert.equal(countSessions(stage), 0);
      closeSync(openSync(file, "wx", 0o600));
      await backup(stage, file);
      assert.equal(lstatSync(file).mode & 0o777, 0o600);
      written++;
    }
    // This is only an offline experiment, not a promotion fence. Recheck the
    // ORIGINAL captured bytes; the candidate's digest cannot certify a changed image.
    {
      using corroboration = openRecoveryRehearsal(
        bytes,
        schemaVersion,
        pinnedReader,
        clock,
      );
      assert.equal(countSessions(corroboration), 0);
    }
    assert.deepEqual(readdirSync(trial.path), ["observation.sqlite"]);
    const st = lstatSync(file);
    assert.equal(st.mode & 0o777, 0o600);
    assert.ok(st.size > 100 && st.size <= 16 * 1024 * 1024);
    assert.notEqual(sha(readFileSync(file)), sha(bytes));
    stageSize = st.size;
    // No migrations, listener, live application path or writable application handle.
    using readonly = new DatabaseSync(file, {
      readOnly: true,
      allowExtension: false,
    });
    // Verify native read-only open before applying SQLite's separate query-only guard.
    assert.throws(() => readonly.exec("CREATE TABLE fixture_write_probe(x)"), {
      errcode: 8,
    });
    readonly.enableDefensive(true);
    readonly.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA query_only=ON",
    );
    reopened++;
    assert.equal(
      readonly.prepare("PRAGMA user_version").get()?.user_version,
      schemaVersion,
    );
    assert.equal(
      readonly.prepare("PRAGMA integrity_check(1)").get()?.integrity_check,
      "ok",
    );
    assert.equal(readonly.prepare("PRAGMA foreign_key_check").get(), undefined);
    assert.equal(countSessions(readonly), 0);
    assert.equal(subjectCount(readonly), 0);
    const retired = readonly
      .prepare(
        "SELECT password, deleted_at FROM identities WHERE username='fernpath'",
      )
      .get();
    assert.ok(
      retired && retired.password === null && retired.deleted_at === now,
    );
    assert.deepEqual(
      readonly
        .prepare(
          "SELECT u.username FROM hidden_profile_scores h JOIN identities u ON h.identity_id=u.id",
        )
        .all()
        .map((r) => r.username),
      ["elmtrail"],
    );
    // Logical session invalidation is deliberately not anonymization: the
    // surviving account's verifier is still sensitive and is required for login.
    const verifier = readonly
      .prepare("SELECT password FROM identities WHERE username='elmtrail'")
      .get()?.password;
    assert.equal(typeof verifier, "string");
    assert.equal(
      await verifyPassword(String(verifier), survivor.password),
      true,
    );
    const app = createApp(readonly, origin, clock);
    assert.equal(await owner(app, survivor.cookie), null);
    assert.equal(await owner(app, retiring.cookie), null);
    assert.equal((await api(app, "/people/fernpath")).status, 404);
    const profile = await api(app, "/people/elmtrail");
    assert.equal(profile.status, 200);
    assert.equal((await profile.json()).person.upvotes, null);
    checksRun++;
  }

  await inspect(current.bytes, () => grant);
  assert.deepEqual([written, reopened, checksRun], [1, 1, 1]);
  assert.deepEqual(readdirSync(inspections), []);
  // Separate cases: older (but legitimately captured) image, unavailable grant,
  // expired point, and a generation change after a file was made but before reopen.
  await assert.rejects(
    inspect(older.bytes, () => grant),
    /does not match/,
  );
  await assert.rejects(
    inspect(current.bytes, () => null),
    /No current/,
  );
  await assert.rejects(
    inspect(current.bytes, () => ({ ...grant, validUntil: now })),
    /No current/,
  );
  assert.deepEqual([written, reopened, checksRun], [1, 1, 1]);
  let reads = 0;
  await assert.rejects(
    inspect(current.bytes, () =>
      ++reads <= 2 ? grant : { ...grant, generation: 3 },
    ),
    /No current/,
  );
  assert.equal(reads, 3);
  assert.deepEqual([written, reopened, checksRun], [2, 1, 1]);
  assert.deepEqual(readdirSync(inspections), []);
  assert.ok(scratchNames.every((p) => !existsSync(p)));
  assert.equal(sha(readFileSync(older.file)), olderHash);
  assert.equal(sha(readFileSync(current.file)), currentHash);
  assert.deepEqual(sourceDigest(), unchanged);
  sourceLayout();
  assert.equal(await owner(liveApp, survivor.cookie), "elmtrail");
  assert.equal(countSessions(db), 1);
  using raw = new DatabaseSync(current.file, {
    readOnly: true,
    allowExtension: false,
  });
  assert.equal(countSessions(raw), 1);
  assert.equal(subjectCount(raw), 0);
  for (const candidate of [older, current]) {
    assert.deepEqual(readdirSync(dirname(candidate.file)), [
      "candidate.sqlite",
    ]);
    assert.equal(lstatSync(candidate.file).mode & 0o777, 0o600);
  }
  return {
    rootPath: root.path,
    report: {
      schema: schemaVersion,
      rawCandidateBytes: current.bytes.length,
      reopenedStageBytes: stageSize,
      staleOrUnavailableAttemptsRejected: 4,
      readonlyReopens: reopened,
      liveSessions: 1,
      rawSessions: 1,
      reopenedSessions: 0,
      accountReportsBeforeRetirement: 2,
      reopenedAccountReportsAfterRetirement: 0,
      pathsLeftInStageWorkspace: readdirSync(inspections).length,
      sourceDbAndWalHashesUnchanged: true,
      rawCaptureHashesUnchanged: true,
      sourcePrivateWalAndShmPresent: true,
      originalCandidatesWithoutSidecars: true,
      survivorPasswordVerifierStillValid: true,
      readOnlyNativeWriteRefused: true,
      retiredProfile: "404",
      survivingProfileScore: "hidden",
      listenerStarted: false,
    },
  };
}

const outcome = await exercise();
assert.equal(existsSync(outcome.rootPath), false);
console.log(JSON.stringify({ ...outcome.report, temporaryRootRemoved: true }));
