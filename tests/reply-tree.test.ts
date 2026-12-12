import { expect, it } from "vitest";
import { hiddenReplies, replyTree } from "../src/reply-tree.ts";
import type { ReplyPageItem } from "../src/model.ts";

function row(
  id: string,
  parent: string | null,
  deleted = false,
): ReplyPageItem {
  return {
    id,
    parent,
    body: deleted ? "" : id,
    author: deleted ? null : "clover",
    authorKind: deleted ? "deleted" : "named",
    canManage: false,
    createdAt: 0,
    editedAt: null,
  };
}

it("orders loaded subtrees and counts live descendants through deleted ancestors", () => {
  const { order, rows } = replyTree([
    row("first", null),
    row("lost", "missing"),
    row("gone", "first", true),
    row("sibling", "first"),
    row("baby", "gone"),
    row("grandchild", "baby"),
  ]);
  expect(order.map((r) => r.item.id)).toEqual([
    "first",
    "gone",
    "baby",
    "grandchild",
    "sibling",
    "lost",
  ]);
  expect(order.map((r) => r.descendants)).toEqual([3, 2, 1, 0, 0, 0]);
  expect(rows.get("lost")?.source).toBeUndefined();
  expect(rows.get("sibling")?.separated).toBe(true);
  expect(rows.get("grandchild")?.separated).toBe(true);
  expect(rows.get("baby")?.separated).toBe(false);
});

it("folds entire subtrees, keeps nested folds and ignores stale folds on deleted rows", () => {
  const { order } = replyTree([
    row("a", null),
    row("b", "a"),
    row("c", "b"),
    row("d", "a", true),
    row("e", "d"),
  ]);
  const folded = new Set(["a", "b", "d"]);
  expect([...hiddenReplies(order, folded)]).toEqual(["b", "c", "d", "e"]);
  folded.delete("a");
  expect([...hiddenReplies(order, folded)]).toEqual(["c"]);
});

it("indexes and hides a deep chain without recursion", () => {
  const { order } = replyTree(
    Array.from({ length: 15000 }, (_, i) =>
      row(String(i), i ? String(i - 1) : null),
    ),
  );
  expect(order[0]?.descendants).toBe(14999);
  expect(order.at(-1)?.depth).toBe(14999);
  expect(hiddenReplies(order, new Set(["0"])).size).toBe(14999);
});
