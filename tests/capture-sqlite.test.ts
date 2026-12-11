import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { openDatabase } from "../server/db.ts";
import { openRecoveryRehearsal } from "../scripts/restore-preflight.ts";

const run = promisify(execFile);
const command = fileURLToPath(
  new URL("../scripts/capture-sqlite.ts", import.meta.url),
);
function invoke(...args: string[]) {
  return run(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", command, ...args],
    { timeout: 12_000 },
  );
}
function fixture(root: string) {
  const src = join(root, "source");
  const dst = join(root, "capture");
  mkdirSync(src, { mode: 0o700 });
  mkdirSync(dst, { mode: 0o700 });
  const live = join(src, "live.sqlite");
  const writer = openDatabase(live);
  for (const suffix of ["", "-wal", "-shm"])
    if (existsSync(live + suffix)) chmodSync(live + suffix, 0o600);
  return { writer, live, dst, final: join(dst, "candidate.sqlite") };
}
const local = it.skipIf(process.platform !== "linux");
local(
  "checks without output files, then publishes one private, self-contained committed snapshot, not restore authority",
  async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst, final } = fixture(dir.path);
    using db = writer;
    db.exec(
      "PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO metadata VALUES('fixture','committed'); INSERT INTO identities(id,username,created_at) VALUES('one','stone-elm',1); INSERT INTO sessions VALUES('fixture_digest','one','one',1,100); BEGIN IMMEDIATE; UPDATE metadata SET value='pending' WHERE key='fixture'",
    );
    expect((await invoke("--check", live, dst)).stdout).toContain(
      "No candidate was written.",
    );
    expect(readdirSync(dst)).toEqual([]);
    const res = await invoke("--capture", live, dst);
    expect(res.stderr).toBe("");
    expect(res.stdout).toBe(
      "Verified unpromoted candidate created. This does not authorize restore.\n",
    );
    expect(readdirSync(dst)).toEqual(["candidate.sqlite"]);
    const st = lstatSync(final);
    expect([st.mode & 0o777, st.nlink]).toEqual([0o600, 1]);
    const bytes = readFileSync(final);
    expect([...bytes.subarray(18, 20)]).toEqual([1, 1]);
    using isolated = new DatabaseSync(final, { readOnly: true });
    expect(
      isolated.prepare("SELECT value FROM metadata WHERE key='fixture'").get()
        ?.value,
    ).toBe("committed");
    expect(isolated.prepare("SELECT count(*) n FROM sessions").get()?.n).toBe(
      1,
    );
    expect(
      db.prepare("SELECT value FROM metadata WHERE key='fixture'").get()?.value,
    ).toBe("pending");
    expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    expect(() => openRecoveryRehearsal(bytes, 7, () => null)).toThrow(
      /No current recovery witness/,
    );
    db.exec("ROLLBACK");
  },
);
local(
  "never adopts a nonempty destination or stale staging marker and never overwrites the final name",
  async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst, final } = fixture(dir.path);
    using db = writer;
    mkdirSync(join(dst, ".capture-pending"), { mode: 0o700 });
    writeFileSync(final, "an existing operator file", { mode: 0o600 });
    await expect(invoke("--capture", live, dst)).rejects.toMatchObject({
      code: 1,
      stderr: expect.not.stringContaining(dir.path),
    });
    expect(readFileSync(final, "utf8")).toBe("an existing operator file");
    expect(readdirSync(dst).sort()).toEqual([
      ".capture-pending",
      "candidate.sqlite",
    ]);
  },
);
local(
  "refuses a missing source, public destination, aliases, and unsupported input without creating a database",
  async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst } = fixture(dir.path);
    using db = writer;
    const missing = join(dir.path, "missing");
    await expect(invoke("--capture", missing, dst)).rejects.toMatchObject({
      code: 1,
    });
    expect(existsSync(missing)).toBe(false);
    chmodSync(dst, 0o755);
    await expect(invoke("--check", live, dst)).rejects.toMatchObject({
      code: 1,
    });
    chmodSync(dst, 0o700);
    const alias = join(dir.path, "alias");
    symlinkSync(dst, alias);
    await expect(invoke("--capture", live, alias)).rejects.toMatchObject({
      code: 1,
    });
    db.exec("CREATE TABLE unrelated(v)");
    await expect(invoke("--capture", live, dst)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("supported Decognito schema"),
    });
    expect(readdirSync(dst)).toEqual([]);
  },
);
local.each(["foreign key", "retired credential", "retired preference"])(
  "refuses a %s inconsistency and cleans private staging",
  async (kind) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst } = fixture(dir.path);
    using db = writer;
    if (kind === "foreign key")
      db.exec(
        "PRAGMA foreign_keys=OFF; INSERT INTO sessions VALUES('fixture','fixture','absent',1,9)",
      );
    else if (kind === "retired credential")
      db.exec(
        "INSERT INTO identities(id,username,password,created_at,deleted_at) VALUES('fixture','quietfern','fixture-verifier',1,2)",
      );
    else
      db.exec(
        "INSERT INTO identities(id,username,created_at,deleted_at) VALUES('fixture','quietfern',1,2); INSERT INTO hidden_profile_scores VALUES('fixture')",
      );
    await expect(invoke("--capture", live, dst)).rejects.toMatchObject({
      code: 1,
      stderr:
        "SQLite or retirement checks failed; no candidate was published.\n",
    });
    expect(readdirSync(dst)).toEqual([]);
  },
);
local(
  "declines a capture over the supported logical size even when pages are only in WAL",
  async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst } = fixture(dir.path);
    using db = writer;
    db.exec(
      "PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO metadata VALUES('size',hex(zeroblob(9*1024*1024)))",
    );
    expect(lstatSync(live).size).toBeLessThan(16 * 1024 * 1024);
    await expect(invoke("--capture", live, dst)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("supported Decognito schema and size"),
    });
    expect(readdirSync(dst)).toEqual([]);
  },
);
local(
  "concurrent operators cannot publish two candidates to the same destination",
  async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "decognito-capture-"));
    const { writer, live, dst } = fixture(dir.path);
    using db = writer;
    const jobs = await Promise.allSettled([
      invoke("--capture", live, dst),
      invoke("--capture", live, dst),
    ]);
    expect(jobs.filter((j) => j.status === "fulfilled")).toHaveLength(1);
    expect(readdirSync(dst)).toEqual(["candidate.sqlite"]);
  },
);
