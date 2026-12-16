// Explicit local operator action. Never called by the server or the restore path.
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { openDatabase } from "../server/db.ts";
import {
  layoutDigest,
  reviewedLayout,
  retainsRetiredModerationSubject,
} from "./recovery-schema.ts";

const maxBytes = 16 * 1024 * 1024; // Same envelope as the offline rehearsal.
const finalName = "candidate.sqlite";
const pendingName = ".capture-pending";
const sidecars = ["-journal", "-wal", "-shm"] as const;
const inputs =
  "Use an existing owner-private source and a separate, empty, owner-private destination directory.";
const layout =
  "The source or copy does not match the supported Decognito schema and size.";
const invalid =
  "SQLite or retirement checks failed; no candidate was published.";
class Refusal extends Error {}
function requireCondition(value: unknown, safeMessage: string): asserts value {
  if (!value) throw new Refusal(safeMessage);
}

// Local POSIX host; no competing changes by another process with the operator's
// uid or root. An owner-private leaf is insufficient under a replaceable parent.
function checkDirectory(path: string, uid: number) {
  requireCondition(
    isAbsolute(path) && resolve(path) === path && realpathSync(path) === path,
    inputs,
  );
  for (let p = path; ; p = dirname(p)) {
    const s = lstatSync(p);
    requireCondition(s.isDirectory() && (s.uid === uid || s.uid === 0), inputs);
    if (p === path)
      requireCondition(s.uid === uid && (s.mode & 0o777) === 0o700, inputs);
    else
      requireCondition(
        (s.mode & 0o022) === 0 || (s.uid === 0 && (s.mode & 0o1000) !== 0),
        inputs,
      );
    if (p === dirname(p)) return;
  }
}
function checkFile(path: string, uid: number) {
  const s = lstatSync(path);
  requireCondition(
    s.isFile() &&
      s.nlink === 1 &&
      s.uid === uid &&
      (s.mode & 0o077) === 0 &&
      (s.mode & 0o400) !== 0,
    inputs,
  );
  return s;
}
function checkPaths(source: string, dest: string, uid: number) {
  requireCondition(
    isAbsolute(source) &&
      resolve(source) === source &&
      dirname(source) !== dest,
    inputs,
  );
  checkDirectory(dirname(source), uid);
  checkFile(source, uid);
  for (const suffix of sidecars) {
    if (lstatSync(source + suffix, { throwIfNoEntry: false }))
      checkFile(source + suffix, uid);
  }
  checkDirectory(dest, uid);
  requireCondition(readdirSync(dest).length === 0, inputs);
}

function checkShape(db: DatabaseSync, expected: string) {
  const pageSize = db.prepare("PRAGMA page_size").get()?.page_size;
  const count = db.prepare("PRAGMA page_count").get()?.page_count;
  requireCondition(
    typeof pageSize === "number" &&
      typeof count === "number" &&
      count > 0 &&
      count * pageSize <= maxBytes &&
      db.prepare("PRAGMA user_version").get()?.user_version === 9 &&
      layoutDigest(db) === expected,
    layout,
  );
  return count * pageSize;
}
function checkContents(db: DatabaseSync) {
  requireCondition(
    db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check === "ok" &&
      !db.prepare("PRAGMA foreign_key_check").get() &&
      !db
        .prepare(
          "SELECT 1 FROM identities WHERE deleted_at IS NOT NULL AND password IS NOT NULL LIMIT 1",
        )
        .get() &&
      !db
        .prepare(
          "SELECT 1 FROM hidden_profile_scores JOIN identities ON identities.id=hidden_profile_scores.identity_id WHERE identities.deleted_at IS NOT NULL LIMIT 1",
        )
        .get() &&
      !db
        .prepare(
          "SELECT 1 FROM moderation_restricted_identities m JOIN identities i ON i.id=m.identity_id WHERE i.deleted_at IS NOT NULL LIMIT 1",
        )
        .get() &&
      !retainsRetiredModerationSubject(db),
    invalid,
  );
}

function syncVerifiedImage(path: string, bytes: number, uid: number) {
  requireCondition(checkFile(path, uid).size === bytes, layout);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(20);
    requireCondition(
      readSync(fd, header, 0, 20, 0) === 20 &&
        header.toString("latin1", 0, 16) === "SQLite format 3\0" &&
        header[18] === 1 &&
        header[19] === 1,
      layout,
    );
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function capture(source: string, dest: string, dryRun: boolean) {
  requireCondition(
    process.platform === "linux" && typeof process.geteuid === "function",
    "Capture requires a local Linux filesystem with POSIX ownership and permissions.",
  );
  const uid = process.geteuid();
  checkPaths(source, dest, uid);
  // Only the disposable in-memory reference runs application migrations, never the source.
  using reference = openDatabase(":memory:");
  requireCondition(
    reference.prepare("PRAGMA user_version").get()?.user_version === 9,
    layout,
  );
  const expected = reviewedLayout(9);
  requireCondition(layoutDigest(reference) === expected, layout);
  const stage = join(dest, pendingName);
  const image = join(stage, finalName);
  let ownsStage = false;
  let published = false;
  try {
    let bytes: number;
    {
      using reader = new DatabaseSync(source, {
        readOnly: true,
        allowExtension: false,
        timeout: 1000,
      });
      reader.enableDefensive(true);
      reader.exec(
        "PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN;",
      );
      // Pin a single WAL read snapshot for the bounds check and the online backup.
      bytes = checkShape(reader, expected);
      if (dryRun) {
        checkContents(reader);
        return;
      }
      mkdirSync(stage, { mode: 0o700 }); // Exclusive; never adopt or remove a pre-existing stage.
      ownsStage = true;
      closeSync(openSync(image, "wx", 0o600));
      await backup(reader, image);
    }
    // Convert only the private copy, never the live source, to a self-contained image.
    {
      using copy = new DatabaseSync(image, { allowExtension: false });
      copy.enableDefensive(true);
      copy.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;");
      requireCondition(
        copy.prepare("PRAGMA journal_mode=DELETE").get()?.journal_mode ===
          "delete",
        invalid,
      );
      copy.exec("PRAGMA query_only=ON;");
      requireCondition(checkShape(copy, expected) === bytes, layout);
      checkContents(copy);
    }
    requireCondition(
      readdirSync(stage).length === 1 && readdirSync(dest).length === 1,
      inputs,
    );
    syncVerifiedImage(image, bytes, uid);
    // Unlike rename(), a hard link cannot clobber an existing final name.
    linkSync(image, join(dest, finalName));
    published = true;
  } finally {
    if (ownsStage) {
      try {
        // Only remove files belonging to this invocation, never someone else's directory contents.
        for (const suffix of ["", ...sidecars]) {
          const path = image + suffix;
          if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
        }
        rmdirSync(stage);
        if (published) {
          const fd = openSync(
            dest,
            constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW,
          );
          try {
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
      } catch {
        throw new Refusal(
          published
            ? "A verified candidate was linked, but cleanup or filesystem sync was not confirmed. Keep it isolated; inspect privately before retrying."
            : "Capture did not publish a candidate; private staging cleanup was not confirmed.",
        );
      }
    }
  }
}

const [mode, source, dest, ...rest] = process.argv.slice(2);
if (
  (mode !== "--check" && mode !== "--capture") ||
  !source ||
  !dest ||
  rest.length
) {
  console.error(
    "Usage: node scripts/capture-sqlite.ts --check|--capture <absolute-source-file> <absolute-empty-private-directory>",
  );
  process.exitCode = 2;
} else {
  process.umask(0o077);
  try {
    await capture(source, dest, mode === "--check");
    console.log(
      mode === "--check"
        ? "Capture prerequisites passed. No candidate was written."
        : "Verified unpromoted candidate created. This does not authorize restore.",
    );
  } catch (error) {
    console.error(
      error instanceof Refusal
        ? error.message
        : "Capture refused or interrupted. Check private paths, permissions, space and database availability.",
    );
    process.exitCode = 1;
  }
}
