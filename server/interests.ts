import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { slug } from "../src/contracts.ts";
import { rows } from "./db.ts";

export const interestSet = z.strictObject({
  interests: z
    .array(slug)
    .max(24)
    .refine(
      (values) => new Set(values).size === values.length,
      "Choose each channel only once.",
    ),
});

export function readInterests(db: DatabaseSync, identity: string): string[] {
  return rows<{ channel: string }>(
    db,
    "SELECT channel FROM channel_settings WHERE identity_id = ? AND subscribed = 1 ORDER BY channel",
    identity,
  ).map(({ channel }) => channel);
}

// Called within the authenticated route's write transaction. Validate the whole
// set first; keep pin and mute separate, and don't keep an empty row as history.
export function replaceInterests(
  db: DatabaseSync,
  identity: string,
  slugs: string[],
) {
  const curated = new Set(
    rows<{ slug: string }>(db, "SELECT slug FROM channels").map(
      ({ slug }) => slug,
    ),
  );
  if (slugs.some((slug) => !curated.has(slug))) return false;

  const before = new Set(readInterests(db, identity));
  const after = new Set(slugs);
  const add =
    db.prepare(`INSERT INTO channel_settings(identity_id,channel,subscribed)
    VALUES (?, ?, 1) ON CONFLICT(identity_id,channel) DO UPDATE SET subscribed = 1`);
  const erase = db.prepare(
    "DELETE FROM channel_settings WHERE identity_id = ? AND channel = ? AND pinned = 0 AND muted = 0",
  );
  const unset = db.prepare(
    "UPDATE channel_settings SET subscribed = 0 WHERE identity_id = ? AND channel = ?",
  );

  for (const slug of before) {
    if (after.has(slug)) continue;
    if (!erase.run(identity, slug).changes) unset.run(identity, slug);
  }
  for (const slug of after) if (!before.has(slug)) add.run(identity, slug);
  return true;
}
