import type { DatabaseSync } from "node:sqlite";
import type { ReplyPageItem } from "../src/model.ts";
import { readReplyInteractionPage } from "./reply-interactions.ts";
import { post, replies } from "./social.ts";

// One deferred, read-only snapshot (not BEGIN IMMEDIATE). The cookie-derived
// viewer, parent, reply rows, and only those rows' summaries must agree, even
// when another SQLite connection commits a block, retirement or vote mid-read.
export function visibleReplyPage(
  db: DatabaseSync,
  postId: string,
  page: number,
  readViewer: () => string | undefined,
) {
  db.exec("BEGIN");
  try {
    const viewer = readViewer() ?? "";
    let result: { replies: ReplyPageItem[]; next: boolean } | undefined;
    if (post(db, viewer, postId)) {
      const list = replies(db, viewer, postId, page);
      const items = list.slice(0, 50);
      const summaries = readReplyInteractionPage(
        db,
        postId,
        items.map((item) => item.id),
        viewer || null,
      );
      result = {
        replies: items.map((item) => {
          // `replies` already produced an allowlisted public DTO. Even if a future
          // query returns an extra summary, a deleted placeholder cannot carry it.
          if (item.authorKind === "deleted") return item;
          const interactions = summaries.get(item.id);
          if (!interactions)
            throw new Error("Inconsistent visible reply snapshot.");
          return { ...item, interactions };
        }),
        next: list.length > 50 && page < 50,
      };
    }
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
