import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { z } from "zod";
import type { PostInput, feedQuery } from "../src/contracts.ts";
import type {
  Channel,
  Person,
  AttributedPost,
  AttributedReply,
} from "../src/model.ts";
import { row, rows, transaction } from "./db.ts";
import { profileDisplayScore } from "./profile-score.ts";

type RawPost = Omit<
  AttributedPost,
  "channels" | "reactions" | "poll" | "saved" | "muted" | "solved" | "canManage"
> & {
  canManage: number;
  saved: number;
  muted: number;
  solved: number;
};

const visiblePostReplies = `
  FROM replies r
  WHERE r.post = p.id AND r.deleted_at IS NULL AND NOT EXISTS
    (SELECT 1 FROM blocks WHERE (owner = ?1 AND target = r.author) OR (target = ?1 AND owner = r.author))
`;
const postJoins = `
  JOIN identities u ON u.id = p.author
  LEFT JOIN post_settings s ON s.identity_id = ?1 AND s.post = p.id`;
const postSource = `FROM posts p ${postJoins}`;
const netVotes =
  "COALESCE((SELECT SUM(value) FROM votes WHERE post = p.id), 0)";
const postFields = `
  SELECT p.id, CASE WHEN p.anonymous = 1 THEN 'nobody' ELSE u.username END AS author,
    CASE WHEN p.anonymous = 1 THEN 'anonymous' ELSE 'named' END AS authorKind,
    (?1 <> '' AND p.author = ?1) AS canManage, p.title, p.body, p.context, p.type,
    p.created_at AS createdAt, p.edited_at AS editedAt, p.closes_at AS closesAt, p.solved,
    ${netVotes} AS score,
    (SELECT COUNT(*) ${visiblePostReplies}) AS replies,
    COALESCE((SELECT value FROM votes WHERE identity_id = ?1 AND post = p.id), 0) AS vote,
    COALESCE(s.saved, 0) AS saved, COALESCE(s.muted, 0) AS muted
`;
const postSelect = `${postFields} ${postSource}`;
const visible = `u.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM blocks
  WHERE (owner = ?1 AND target = u.id) OR (target = ?1 AND owner = u.id))`;

const unmutedChannel = `NOT EXISTS (SELECT 1 FROM post_channels pc JOIN channel_settings cs ON cs.channel = pc.channel
      WHERE cs.identity_id = ?1 AND cs.muted = 1 AND pc.post = p.id)`;
const unmutedPost = "COALESCE(s.muted, 0) = 0";
const subscribedChannel = `EXISTS (SELECT 1 FROM post_channels pc JOIN channel_settings cs
      ON cs.channel = pc.channel WHERE cs.identity_id = ?1 AND cs.subscribed = 1 AND pc.post = p.id)`;
const recentOrder = "p.created_at DESC, p.id DESC";
function recentIds(cutoff: string, key: "id" | "rowid AS postrow") {
  return `SELECT ${key} FROM posts WHERE created_at >= ${cutoff}
      ORDER BY created_at DESC, id DESC LIMIT 600`;
}
function recentPool(cutoff: string) {
  return `p.id IN (${recentIds(cutoff, "id")})`;
}

// On page one, check each post's at most three tags against the reader's
// fixed set. IS TRUE keeps IN a membership test, not a loop over every
// setting for every candidate. Skip the tag probe when the set is empty.
function matchesTag(flag: "muted" | "subscribed") {
  const channels = `SELECT channel FROM channel_settings WHERE identity_id = ?1 AND ${flag} = 1`;
  return `(CASE WHEN EXISTS (${channels}) THEN EXISTS (
      SELECT 1 FROM post_channels pc WHERE pc.post = p.id AND (pc.channel IN (${channels})) IS TRUE
    ) ELSE 0 END)`;
}
function rankValue(
  recency: string,
  subscription: string | false,
  net: string = netVotes,
) {
  return `(${subscription ? `8 * ${subscription} +` : ""}
        min(6, max(-6, ${net})) +
        max(0, 12.0 - (${recency} - p.created_at) / 21600000.0))`;
}
function rankOrder(
  recency: string,
  subscription: string | false,
  net: string = netVotes,
) {
  return `${rankValue(recency, subscription, net)} DESC, ${recentOrder}`;
}

function expand(db: DatabaseSync, list: RawPost[], viewer: string) {
  if (!list.length) return [];
  const placeholders = list.map(() => "?").join(",");
  const ids = list.map((item) => item.id);
  const channels = rows<{ post: string; channel: string }>(
    db,
    `SELECT post, channel FROM post_channels WHERE post IN (${placeholders}) ORDER BY priority`,
    ...ids,
  );
  const reactions = rows<{
    post: string;
    emoji: string;
    count: number;
    active: number;
  }>(
    db,
    `SELECT post, emoji, COUNT(*) AS count, MAX(identity_id = ?) AS active FROM reactions
     WHERE post IN (${placeholders}) GROUP BY post, emoji ORDER BY emoji`,
    viewer,
    ...ids,
  );
  const polls = rows<{
    post: string;
    position: number;
    label: string;
    votes: number;
    active: number;
  }>(
    db,
    `SELECT o.post, o.position, o.label, COUNT(v.identity_id) AS votes,
       COALESCE(MAX(v.identity_id = ?),0) AS active
     FROM poll_options o LEFT JOIN poll_votes v ON v.post = o.post AND v.position = o.position
     WHERE o.post IN (${placeholders}) GROUP BY o.post, o.position ORDER BY o.position`,
    viewer,
    ...ids,
  );
  // Public DTOs explicitly name their fields; an internal query column is not a wire field.
  return list.map((item): AttributedPost => ({
    id: item.id,
    author: item.author,
    authorKind: item.authorKind,
    canManage: Boolean(item.canManage),
    title: item.title,
    body: item.body,
    context: item.context,
    type: item.type,
    createdAt: item.createdAt,
    editedAt: item.editedAt,
    closesAt: item.closesAt,
    score: item.score,
    replies: item.replies,
    vote: item.vote,
    solved: Boolean(item.solved),
    saved: Boolean(item.saved),
    muted: Boolean(item.muted),
    channels: channels
      .filter((channel) => channel.post === item.id)
      .map((channel) => channel.channel),
    reactions: reactions
      .filter((reaction) => reaction.post === item.id)
      .map(({ emoji, count, active }) => ({
        emoji,
        count,
        active: Boolean(active),
      })),
    poll: polls
      .filter((poll) => poll.post === item.id)
      .map(({ position, label, votes, active }) => ({
        position,
        label,
        votes,
        active: Boolean(active),
      })),
  }));
}

export function post(db: DatabaseSync, viewer: string, id: string) {
  const match = row<RawPost>(
    db,
    `${postSelect} WHERE ${visible} AND p.id = ?2`,
    viewer,
    id,
  );
  return match && expand(db, [match], viewer)[0];
}

export function feed(
  db: DatabaseSync,
  viewer: string,
  filters: z.infer<typeof feedQuery>,
  now: number,
) {
  const params: SQLInputValue[] = [viewer];
  const placeholder = (value: SQLInputValue) => {
    params.push(value);
    return `?${params.length}`;
  };
  const windowed =
    (filters.view === "interests" || filters.view === "world") &&
    !filters.q &&
    !filters.author &&
    !filters.channel;
  const personalized =
    windowed && !!viewer && filters.view === "interests" && !filters.sort;
  const firstInterests = personalized && filters.page === 1;
  const clauses = [visible];
  if (filters.author)
    clauses.push(
      `p.anonymous = 0 AND u.username = ${placeholder(filters.author)}`,
    );
  if (filters.channel) {
    clauses.push(
      `EXISTS (SELECT 1 FROM post_channels WHERE post = p.id AND channel = ${placeholder(filters.channel)})`,
    );
  } else if (filters.view !== "saved" && !filters.author) {
    clauses.push(
      firstInterests ? `NOT ${matchesTag("muted")}` : unmutedChannel,
    );
  }
  if (!filters.author && filters.view !== "saved") clauses.push(unmutedPost);
  if (filters.view === "saved") clauses.push("s.saved = 1");
  if (filters.view === "friends")
    clauses.push(
      "p.anonymous = 0 AND EXISTS (SELECT 1 FROM friends WHERE owner = ?1 AND target = u.id)",
    );
  if (filters.type) clauses.push(`p.type = ${placeholder(filters.type)}`);
  if (filters.status)
    clauses.push(
      filters.status === "solved"
        ? "p.solved = 1"
        : `p.type IN ('Question', 'Help') AND p.solved = 0 AND NOT EXISTS (SELECT 1 ${visiblePostReplies})`,
    );
  if (filters.q) {
    const terms = filters.q
      .normalize("NFKC")
      .match(/[\p{L}\p{N}]+/gu)
      ?.slice(0, 8);
    if (!terms?.length) return { posts: [], next: false };
    const query = placeholder(
      terms.map((term) => '"' + term + '"').join(" AND "),
    );
    clauses.push(`(p.rowid IN (SELECT rowid FROM posts_search WHERE posts_search MATCH ${query} LIMIT 500)
      OR p.id IN (SELECT r.post FROM replies_search
        JOIN replies r ON r.rowid = replies_search.rowid
        WHERE replies_search MATCH ${query} AND NOT EXISTS (SELECT 1 FROM blocks
          WHERE (owner = ?1 AND target = r.author) OR (target = ?1 AND owner = r.author)) LIMIT 500))`);
  }
  const cutoff = windowed ? placeholder(now - 30 * 86_400_000) : "";
  const clock = windowed ? placeholder(now) : "";
  const offset = placeholder((filters.page - 1) * 15);
  if (windowed && !firstInterests) clauses.push(recentPool(cutoff));
  const where = clauses.join(" AND ");
  let sql: string;
  if (firstInterests) {
    // Stream the same 600 global candidates before applying viewer filters.
    // Rowids are statement-local join keys, never output or used to rank.
    // Carry both tie keys through the LIMIT so SQLite can reuse its order.
    sql = `
    WITH page AS (
      SELECT p.rowid AS postrow, p.created_at, p.id,
             ${rankValue(clock, matchesTag("subscribed"))} AS rank
      FROM (${recentIds(cutoff, "rowid AS postrow")}) recent
      JOIN posts p ON p.rowid = recent.postrow ${postJoins}
      WHERE ${where} ORDER BY rank DESC, ${recentOrder} LIMIT 16 OFFSET ${offset}
    )
    ${postFields} FROM page JOIN posts p ON p.rowid = page.postrow ${postJoins}
    ORDER BY page.rank DESC, page.created_at DESC, page.id DESC`;
  } else if (personalized) {
    // Later ranked pages must not hydrate rows discarded by OFFSET.
    sql = `
    WITH page AS MATERIALIZED (
      SELECT p.id, ${rankValue(clock, subscribedChannel)} AS rank
      ${postSource} WHERE ${where}
      ORDER BY rank DESC, ${recentOrder} LIMIT 16 OFFSET ${offset}
    )
    ${postSelect} JOIN page ON page.id = p.id
    ORDER BY page.rank DESC, ${recentOrder}`;
  } else {
    let order = recentOrder;
    if (filters.sort === "popular")
      order = "score DESC, p.created_at DESC, p.id DESC";
    else if (windowed && !filters.sort)
      order = rankOrder(
        clock,
        filters.view === "interests" && subscribedChannel,
      );
    sql = `${postSelect} WHERE ${where} ORDER BY ${order} LIMIT 16 OFFSET ${offset}`;
  }
  const list = rows<RawPost>(db, sql, ...params);
  return {
    posts: expand(db, list.slice(0, 15), viewer),
    next: list.length > 15 && filters.page < 50,
  };
}

// This query is only exposed by the authenticated, loopback-only preview.
// Restrict and rank the same global retrieval pool as the ordinary Interests feed.
// Reserve one position across the whole list, not one position on every page.
// Number the eligible subset of the bounded retrieval pool before consulting reply histories.
// The single-chain probe stops once the oldest unanswered post is found. If every post is
// answered it checks each eligible history once, without scanning older global posts.
const opportunityRanking = `
  WITH RECURSIVE candidates AS MATERIALIZED (
    SELECT p.id, p.created_at, p.type, p.solved, ${netVotes} AS net, ${subscribedChannel} AS subscribed
    ${postSource}
    WHERE ${recentPool("?2")} AND ${visible} AND ${unmutedChannel} AND ${unmutedPost}
  ), ranked AS MATERIALIZED (
    SELECT p.*, ROW_NUMBER() OVER (ORDER BY ${rankOrder("?3", "p.subscribed", "p.net")}) AS pos FROM candidates p
  ), eligible AS MATERIALIZED (
    SELECT p.id, ROW_NUMBER() OVER (ORDER BY p.created_at, p.id) AS n FROM ranked p
    WHERE p.pos >= 8 AND p.subscribed = 1 AND p.type IN ('Question','Help') AND p.solved = 0
      AND p.created_at BETWEEN (?3 - 43200000) AND (?3 - 7200000)
  ), probe(n, id, unanswered) AS (
    SELECT 0, NULL, 0
    UNION ALL
    SELECT p.n, p.id, NOT EXISTS (SELECT 1 ${visiblePostReplies})
    FROM probe JOIN eligible p ON p.n = probe.n + 1 WHERE NOT probe.unanswered
  ), chosen AS (
    SELECT id FROM probe WHERE unanswered LIMIT 1
  )`;
const opportunityOrder = `SELECT id, pos,
    CASE WHEN pos < 8 THEN 0 WHEN id = (SELECT id FROM chosen) THEN 1 ELSE 2 END AS segment
    FROM ranked ORDER BY segment, pos`;
const opportunityPage = `${opportunityRanking}, page AS MATERIALIZED (
    ${opportunityOrder} LIMIT 16 OFFSET ?4
  )
  ${postSelect} JOIN page ON page.id = p.id ORDER BY page.segment, page.pos`;

/** Only for the isolated opt-in cursor route. Nothing but bounded post IDs leaves this step. */
export function freezeOpportunityOrder(
  db: DatabaseSync,
  viewer: string,
  now: number,
) {
  return rows<{ id: string }>(
    db,
    `${opportunityRanking} ${opportunityOrder} LIMIT 600`,
    viewer,
    now - 30 * 86_400_000,
    now,
  ).map(({ id }) => id);
}

// Initial ranking is frozen; authorization, post text and viewer-specific DTO fields are not.
// Recheck membership in the original sequence, not membership in today's differently ranked top 600.
export function visibleOpportunitySlice(
  db: DatabaseSync,
  viewer: string,
  ids: string[],
  from: number,
  now: number,
) {
  const list = rows<RawPost>(
    db,
    `
    WITH slice AS MATERIALIZED (
      SELECT p.id, j.key AS offset FROM json_each(?2) j
      JOIN posts p ON p.id = j.value JOIN identities u ON u.id = p.author
      LEFT JOIN post_settings s ON s.identity_id = ?1 AND s.post = p.id
      WHERE j.key >= ?3 AND p.created_at >= ?4 AND ${visible} AND ${unmutedPost} AND ${unmutedChannel}
      ORDER BY j.key LIMIT 16
    )
    ${postSelect} JOIN slice ON slice.id = p.id
    ORDER BY slice.offset`,
    viewer,
    JSON.stringify(ids),
    from,
    now - 30 * 86_400_000,
  );
  return {
    posts: expand(db, list.slice(0, 15), viewer),
    next: list[15] && ids.indexOf(list[15].id, from),
  };
}

/** Caller holds a read snapshot that also establishes the authenticated account's Feed setting. */
export function opportunityFeed(
  db: DatabaseSync,
  viewer: string,
  page: number,
  now: number,
) {
  const list = rows<RawPost>(
    db,
    opportunityPage,
    viewer,
    now - 30 * 86_400_000,
    now,
    (page - 1) * 15,
  );
  return {
    posts: expand(db, list.slice(0, 15), viewer),
    next: list.length > 15 && page < 50,
  };
}

export function channels(db: DatabaseSync, viewer: string): Channel[] {
  return rows<
    Omit<Channel, "subscribed" | "pinned" | "muted"> & {
      subscribed: number;
      pinned: number;
      muted: number;
    }
  >(
    db,
    `
    SELECT c.*, COALESCE(s.subscribed,0) AS subscribed, COALESCE(s.pinned,0) AS pinned, COALESCE(s.muted,0) AS muted,
      (SELECT COUNT(*) FROM post_channels pc WHERE pc.channel = c.slug) AS posts
    FROM channels c LEFT JOIN channel_settings s ON s.channel = c.slug AND s.identity_id = ?
    ORDER BY s.pinned DESC, c.rowid
  `,
    viewer,
  ).map(({ subscribed, pinned, muted, ...channel }) => ({
    ...channel,
    subscribed: Boolean(subscribed),
    pinned: Boolean(pinned),
    muted: Boolean(muted),
  }));
}

const publicPerson = `SELECT u.id, u.username, u.bio, u.created_at AS joined,
  (SELECT COUNT(*) FROM friends WHERE target = u.id) AS friends,
  (SELECT COUNT(*) FROM posts WHERE author = u.id AND anonymous = 0) AS posts,
  ${profileDisplayScore} AS upvotes,
  EXISTS(SELECT 1 FROM friends WHERE owner = ?1 AND target = u.id) AS added,
  EXISTS(SELECT 1 FROM friends WHERE target = ?1 AND owner = u.id) AS addsViewer,
  EXISTS(SELECT 1 FROM blocks WHERE owner = ?1 AND target = u.id) AS blocked
  FROM identities u`;

type RawPerson = Omit<Person, "added" | "blocked" | "mutual" | "channels"> & {
  id: string;
  added: number;
  addsViewer: number;
  blocked: number;
};

function publicProfile(db: DatabaseSync, entry: RawPerson): Person {
  const date = new Date(entry.joined);
  const channelRows = rows<{ channel: string }>(
    db,
    `
    SELECT pc.channel FROM post_channels pc JOIN posts p ON p.id = pc.post
    WHERE p.author = ? AND p.anonymous = 0 GROUP BY pc.channel ORDER BY COUNT(*) DESC, pc.channel LIMIT 3`,
    entry.id,
  );
  return {
    username: entry.username,
    bio: entry.bio,
    friends: entry.friends,
    posts: entry.posts,
    upvotes: entry.upvotes,
    joined: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    added: Boolean(entry.added),
    mutual: Boolean(entry.added && entry.addsViewer),
    blocked: Boolean(entry.blocked),
    channels: channelRows.map((entry) => entry.channel),
  };
}

export function person(db: DatabaseSync, viewer: string, username: string) {
  const entry = row<RawPerson>(
    db,
    `${publicPerson} WHERE u.username = ?2 AND u.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM blocks WHERE owner = u.id AND target = ?1)`,
    viewer,
    username,
  );
  return entry && publicProfile(db, entry);
}

export function people(db: DatabaseSync, viewer: string, q: string) {
  return rows<RawPerson>(
    db,
    `${publicPerson} WHERE ${visible} AND u.id <> ?1 AND instr(u.username, ?2) = 1
    ORDER BY (u.username = ?2) DESC,
    EXISTS(SELECT 1 FROM posts p JOIN post_channels pc ON pc.post = p.id JOIN channel_settings s
      ON s.channel = pc.channel WHERE p.author = u.id AND p.anonymous = 0 AND s.identity_id = ?1 AND s.subscribed = 1) DESC,
    u.created_at DESC, u.id DESC LIMIT 12`,
    viewer,
    q,
  ).map((entry) => publicProfile(db, entry));
}

export function createPost(
  db: DatabaseSync,
  author: string,
  input: PostInput,
  now: number,
) {
  return transaction(db, () => insertPost(db, author, input, now));
}

// Caller holds the write transaction for the post and all its child records.
export function insertPost(
  db: DatabaseSync,
  author: string,
  input: PostInput,
  now: number,
  anonymous = false,
) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO posts(id, author, title, body, context, type, created_at, closes_at, anonymous)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    author,
    input.title,
    input.body,
    input.context,
    input.type,
    now,
    input.closesAt ? Date.parse(input.closesAt) : null,
    Number(anonymous),
  );
  const tag = db.prepare(
    "INSERT INTO post_channels(post, channel, priority) VALUES (?, ?, ?)",
  );
  for (const [index, channel] of input.channels.entries())
    tag.run(id, channel, index);
  const option = db.prepare(
    "INSERT INTO poll_options(post, position, label) VALUES (?, ?, ?)",
  );
  for (const [index, label] of (input.options ?? []).entries())
    option.run(id, index, label);
  return id;
}

export function replies(
  db: DatabaseSync,
  viewer: string,
  id: string,
  page: number,
) {
  return rows<Omit<AttributedReply, "canManage"> & { canManage: number }>(
    db,
    `SELECT r.id, r.parent, CASE WHEN r.deleted_at IS NOT NULL THEN NULL WHEN r.anonymous = 1 THEN 'nobody' ELSE u.username END AS author,
      CASE WHEN r.deleted_at IS NOT NULL THEN 'deleted' WHEN r.anonymous = 1 THEN 'anonymous' ELSE 'named' END AS authorKind,
      (r.deleted_at IS NULL AND ?1 <> '' AND r.author = ?1) AS canManage, r.body,
    r.created_at AS createdAt, r.edited_at AS editedAt FROM replies r JOIN identities u ON u.id = r.author
    WHERE r.post = ?2 AND (r.deleted_at IS NOT NULL OR (${visible})) ORDER BY r.created_at, r.id LIMIT 51 OFFSET ?3`,
    viewer,
    id,
    (page - 1) * 50,
  ).map((reply): AttributedReply => ({
    id: reply.id,
    parent: reply.parent,
    author: reply.author,
    authorKind: reply.authorKind,
    canManage: Boolean(reply.canManage),
    body: reply.body,
    createdAt: reply.createdAt,
    editedAt: reply.editedAt,
  }));
}
