import { execFile, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { openDatabase, transaction } from "../server/db.ts";
import { openRecoveryRehearsal } from "../scripts/restore-preflight.ts";

const run = promisify(execFile);
const capture = fileURLToPath(
  new URL("../scripts/capture-sqlite.ts", import.meta.url),
);
const holder = fileURLToPath(
  new URL("./fixtures/recovery-holder.ts", import.meta.url),
);

async function withHolder(
  dir: string,
  check: (status: unknown) => Promise<void>,
  crash = false,
) {
  const child = fork(holder, [], {
    cwd: dir,
    execArgv: ["--disable-warning=ExperimentalWarning"],
    timeout: 15_000,
  });
  const exit = once(child, "exit");
  try {
    const [status] = await Promise.race([once(child, "message"), exit]);
    await check(status);
    if (status === "held") {
      if (crash) child.kill("SIGKILL");
      else child.send("release");
    }
    expect(await exit).toEqual(crash ? [null, "SIGKILL"] : [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exit;
  }
}

const present = (db: DatabaseSync) => ({
  sessions: db.prepare("SELECT count(*) n FROM sessions").get()?.n,
  posts: db.prepare("SELECT count(*) n FROM posts").get()?.n,
  active: db
    .prepare("SELECT count(*) n FROM identities WHERE deleted_at IS NULL")
    .get()?.n,
  pending: db.prepare("SELECT 1 FROM metadata WHERE key='pending'").get(),
});

it.skipIf(process.platform !== "linux").each(["release", "crash"])(
  "excludes a WAL writer during capture and preflight only until holder %s",
  async (end) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "decognito-writer-"));
    const src = join(root.path, "source");
    mkdirSync(src, { mode: 0o700 });
    const file = join(src, "fixture.sqlite");
    closeSync(openSync(file, "wx", 0o600));
    using writer = openDatabase(file);
    writer.exec(`
      PRAGMA busy_timeout=0;
      INSERT INTO identities(id, username, created_at) VALUES ('a','elmtrail',1),('b','fernpath',2);
      INSERT INTO sessions VALUES ('fixture-a','first','a',1,100), ('fixture-b','second','b',2,100);
      INSERT INTO posts(id, author, title, body, type, created_at)
        VALUES ('one','a','A','','Question',3), ('two','b','B','','Question',4);
    `);
    expect(writer.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe(
      "wal",
    );

    // A writer already in progress wins. Don't treat a refused lock as a fence.
    writer.exec("BEGIN IMMEDIATE");
    await withHolder(src, async (status) => {
      expect(status).toBe("busy");
    });
    writer.exec(`
      DELETE FROM sessions WHERE identity_id='b';
      DELETE FROM posts WHERE author='b';
      UPDATE identities SET deleted_at=5 WHERE id='b';
      COMMIT;
    `);
    const settled = { sessions: 1, posts: 1, active: 1, pending: undefined };
    const removeLast = () =>
      transaction(writer, () => {
        writer.exec("DELETE FROM sessions; DELETE FROM posts");
      });
    const refused = () => {
      expect(removeLast).toThrow(expect.objectContaining({ errcode: 5 }));
      expect(writer.isTransaction).toBe(false);
      expect(present(writer)).toEqual(settled);
    };
    const dest = join(root.path, "capture");
    mkdirSync(dest, { mode: 0o700 });
    const candidate = join(dest, "candidate.sqlite");
    const read = () => readFileSync(candidate);
    let generation = 1;
    let digest = "";
    const point = () => ({
      generation,
      snapshotSha256: digest,
      validFrom: 1,
      validUntil: 100,
    });
    const preflight = () => openRecoveryRehearsal(read(), 7, point, () => 10);

    await withHolder(
      src,
      async (status) => {
        expect(status).toBe("held");
        refused();
        await run(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            capture,
            "--capture",
            file,
            dest,
          ],
          { timeout: 10_000 },
        );
        digest = createHash("sha256").update(read()).digest("hex");
        using raw = new DatabaseSync(candidate, { readOnly: true });
        expect(present(raw)).toEqual(settled);
        expect(
          raw.prepare("SELECT id, identity_id FROM sessions").all(),
        ).toEqual([{ id: "first", identity_id: "a" }]);
        using stage = preflight();
        expect(present(stage)).toEqual({ ...settled, sessions: 0 });
        expect(stage.prepare("SELECT id FROM posts").get()?.id).toBe("one");
        expect(
          stage
            .prepare("SELECT id FROM identities WHERE deleted_at IS NOT NULL")
            .get()?.id,
        ).toBe("b");
        refused();
      },
      end === "crash",
    );

    // A fresh attempt from the already-open handle can now commit. The source
    // is healthy, yet the previous grant could let the deleted post reappear.
    expect(present(writer)).toEqual(settled);
    removeLast();
    using reopened = new DatabaseSync(file, { readOnly: true });
    expect(present(reopened)).toEqual({ ...settled, sessions: 0, posts: 0 });
    expect(
      reopened.prepare("PRAGMA integrity_check").get()?.integrity_check,
    ).toBe("ok");
    expect(reopened.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
    using stale = preflight();
    expect(present(stale).posts).toBe(1);
    // The fixture must explicitly withdraw old authority. A generation bump
    // with the very same hash is insufficient even if both reads agree.
    generation++;
    using relabelled = preflight();
    expect(present(relabelled).posts).toBe(1);
    expect(() =>
      openRecoveryRehearsal(
        read(),
        7,
        () => null,
        () => 10,
      ),
    ).toThrow(/No current/);
  },
  25_000,
);
