import type { DatabaseSync } from "node:sqlite";
import type { Context } from "hono";
import { uuid } from "../src/contracts.ts";
import { setReplyReaction, setReplyVote } from "./reply-interactions.ts";

// Registered below the app's exact-origin, body-size and rate-limit middleware.
// readJson is the same JSON media-type/parser used by the other write routes.
export function replyInteractionWrite(
  db: DatabaseSync,
  kind: "vote" | "reaction",
  readViewer: (c: Context) => string | undefined,
  readJson: (c: Context) => Promise<unknown>,
) {
  const change = kind === "vote" ? setReplyVote : setReplyReaction;
  return async (c: Context) => {
    if (!readViewer(c)) return c.json({ error: "Sign in to do that." }, 401);
    const post = uuid.safeParse(c.req.param("id"));
    const reply = uuid.safeParse(c.req.param("reply"));
    if (!post.success || !reply.success)
      return c.json({ error: "Invalid discussion or reply identifier." }, 400);
    const input = await readJson(c);
    // Parse outside the SQLite write lock. The domain checks the session again
    // from the actual cookie inside its own transaction, never from the input.
    const result = change(
      db,
      { post: post.data, reply: reply.data },
      () => readViewer(c),
      input,
    );
    if (result.ok) return c.json({ ok: true });
    switch (result.reason) {
      case "invalid-input":
        return c.json({ error: "Invalid reply interaction." }, 400);
      case "sign-in":
        return c.json({ error: "Sign in to do that." }, 401);
      case "restricted":
        return c.json(
          { error: "Public participation is restricted for this identity." },
          403,
        );
      case "unavailable":
        return c.json({ error: "That reply is unavailable." }, 404);
      case "self-vote":
        return c.json({ error: "You can’t vote on your own reply." }, 422);
    }
  };
}
