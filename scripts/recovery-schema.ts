// Offline operator tools only. These pins describe the reviewed schema, not data,
// freshness or permission to restore. A new migration needs an explicit review.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const reviewed = new Map([
  [4, "eaf0c69f3c298d86280f5413b1ac9fd574785e2fd5f408b037cebec4f5c8174c"],
  [5, "5ecb7240f8c74c93b35824db891d3ad5375ea4eee6978088eac682d3e364c1c1"],
  [6, "cef6f0fa4f608bdac2b8055ada09ade15cad54dbbfa6489bb774ff2e4477a094"],
  [7, "3fe139af6d83dcd7dbf077e11d6eb8fdab77e8d0db69604aaa0bb61e51feb06e"],
  [8, "a88063cd40b01e3c351732c7f67c5ac629423a7d5956e817150c7c655777c92f"],
]);

export function reviewedLayout(version: number) {
  const pin = reviewed.get(version);
  if (!pin)
    throw new Error("A valid, explicitly reviewed schema version is required.");
  return pin;
}

export function layoutDigest(db: DatabaseSync) {
  // Do not depend on row order, page numbers, or SQLite-managed optimizer stats.
  const objects = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
    )
    .all();
  return createHash("sha256").update(JSON.stringify(objects)).digest("hex");
}
