import type { ReplyPageItem as Reply } from "./model";

export type ReplyRow = {
  item: Reply;
  source: ReplyRow | undefined;
  depth: number;
  separated: boolean;
  descendants: number;
};

// Use the server order within each sibling group. Do not invent a parent
// for replies whose source is not in this viewer's loaded pages.
export function replyTree(items: Reply[]) {
  const ids = new Set(items.map((item) => item.id));
  const children = new Map<string | null, Reply[]>();
  for (const item of items) {
    const key = item.parent && ids.has(item.parent) ? item.parent : null;
    const group = children.get(key) ?? [];
    group.push(item);
    children.set(key, group);
  }
  const rows = new Map<string, ReplyRow>();
  const order: ReplyRow[] = [];
  const stack: ReplyRow[] = [];
  function enqueue(source?: ReplyRow) {
    const siblings = children.get(source?.item.id ?? null) ?? [];
    const depth = source ? source.depth + 1 : 0;
    for (let i = siblings.length - 1; i >= 0; i--) {
      stack.push({
        item: siblings[i]!,
        source,
        depth,
        separated: !!source && (i > 0 || depth >= 3),
        descendants: 0,
      });
    }
  }
  // Iterative walks handle deep discussions without recursive rendering.
  enqueue();
  while (stack.length) {
    const row = stack.pop()!;
    rows.set(row.item.id, row);
    order.push(row);
    enqueue(row);
  }
  // Deleted placeholders preserve ancestry but are not live replies.
  for (let i = order.length - 1; i >= 0; i--) {
    const { source, item, descendants } = order[i]!;
    if (source) source.descendants += descendants + (item.author ? 1 : 0);
  }
  return { rows, order };
}

export function hiddenReplies(order: ReplyRow[], folded: ReadonlySet<string>) {
  const hidden = new Set<string>();
  for (const { item, source } of order) {
    if (
      source &&
      (hidden.has(source.item.id) ||
        (source.item.author &&
          source.descendants &&
          folded.has(source.item.id)))
    )
      hidden.add(item.id);
  }
  return hidden;
}
