// Offline rehearsal only. No file paths, promotion, network listener or runtime imports.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  layoutDigest,
  reviewedLayout,
  retainsRetiredModerationSubject,
} from "./recovery-schema.ts";

export interface CurrentRecoveryPoint {
  generation: number;
  snapshotSha256: string;
  validFrom: number;
  validUntil: number;
}

// Must read the currently authorized point independently of the candidate and its
// catalogue. There is intentionally no production implementation or default.
type ReadCurrentPoint = () => CurrentRecoveryPoint | null;

function current(read: ReadCurrentPoint, now: () => number) {
  const point = read();
  const time = now();
  if (
    !point ||
    !Number.isSafeInteger(point.generation) ||
    point.generation < 1 ||
    typeof point.snapshotSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(point.snapshotSha256) ||
    !Number.isSafeInteger(time) ||
    !Number.isSafeInteger(point.validFrom) ||
    !Number.isSafeInteger(point.validUntil) ||
    point.validFrom > time ||
    time >= point.validUntil
  )
    throw new Error("No current recovery witness; keep the service offline.");
  return { ...point };
}

/** Returns only a disposable, query-only in-memory stage. The caller must close it. */
export function openRecoveryRehearsal(
  snapshot: Uint8Array,
  reviewedSchemaVersion: number,
  readCurrent: ReadCurrentPoint,
  now = Date.now,
): DatabaseSync {
  // Set by the reviewing caller, never inferred from the snapshot or its sidecar.
  const layout = reviewedLayout(reviewedSchemaVersion);
  const before = current(readCurrent, now);
  // This bound applies only to the in-memory rehearsal, not production capacity.
  if (snapshot.byteLength < 100 || snapshot.byteLength > 16 * 1024 * 1024)
    throw new Error("Snapshot exceeds the rehearsal format or size bounds.");
  // Hash and parse the exact same owned bytes. Never open SQLite on an input path.
  const bytes = Buffer.from(snapshot);
  if (
    createHash("sha256").update(bytes).digest("hex") !== before.snapshotSha256
  )
    throw new Error("Snapshot does not match the current recovery witness.");
  if (
    bytes.toString("latin1", 0, 16) !== "SQLite format 3\0" ||
    bytes[18] !== 1 ||
    bytes[19] !== 1
  )
    throw new Error("Expected a self-contained rollback-journal SQLite image.");

  const stage = new DatabaseSync(":memory:", { allowExtension: false });
  try {
    stage.enableDefensive(true);
    stage.deserialize(bytes);
    stage.exec(
      "PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON;",
    );
    if (
      stage.prepare("PRAGMA user_version").get()?.user_version !==
        reviewedSchemaVersion ||
      layoutDigest(stage) !== layout ||
      stage.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !==
        "ok" ||
      stage.prepare("PRAGMA foreign_key_check").get() ||
      stage
        .prepare(
          "SELECT 1 FROM identities WHERE deleted_at IS NOT NULL AND password IS NOT NULL LIMIT 1",
        )
        .get()
    )
      throw new Error(
        "Snapshot failed schema, integrity or credential checks.",
      );

    // Retirement preserves the identity row, so a foreign key alone cannot
    // detect a profile preference that should have been removed.
    if (
      reviewedSchemaVersion >= 7 &&
      stage
        .prepare(
          "SELECT 1 FROM hidden_profile_scores h JOIN identities u ON u.id = h.identity_id WHERE u.deleted_at IS NOT NULL LIMIT 1",
        )
        .get()
    )
      throw new Error("Snapshot retains a retired profile preference.");

    if (
      reviewedSchemaVersion >= 8 &&
      stage
        .prepare(
          "SELECT 1 FROM moderation_restricted_identities m JOIN identities i ON i.id=m.identity_id WHERE i.deleted_at IS NOT NULL LIMIT 1",
        )
        .get()
    )
      throw new Error("Snapshot retains a retired moderation restriction.");

    if (reviewedSchemaVersion >= 9 && retainsRetiredModerationSubject(stage))
      throw new Error("Snapshot retains a retired moderation subject.");

    // FTS5 stores external-content indexes. A rank of 1 checks their agreement
    // with the underlying rows, not just the integrity of each index in isolation.
    // These INSERT-form checks run only on the private in-memory copy.
    try {
      stage.exec(`
        INSERT INTO posts_search(posts_search, rank) VALUES('integrity-check', 1);
        INSERT INTO replies_search(replies_search, rank) VALUES('integrity-check', 1);
      `);
    } catch {
      throw new Error("Snapshot failed search index integrity checks.");
    }

    // A valid session in the source is not a valid session after recovery.
    stage.exec("DELETE FROM sessions; PRAGMA query_only = ON;");
    if (stage.prepare("SELECT 1 FROM sessions LIMIT 1").get())
      throw new Error("Restored sessions remain in the rehearsal.");
    const after = current(readCurrent, now);
    if (
      after.generation !== before.generation ||
      after.snapshotSha256 !== before.snapshotSha256
    )
      throw new Error("Recovery point changed during verification.");
    return stage;
  } catch (error) {
    stage.close();
    throw error;
  }
}
