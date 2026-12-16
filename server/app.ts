import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  channelInput,
  feedQuery,
  names,
  password,
  postEdit,
  postInput,
  registration,
  replyInput,
  settingsInput,
  slug,
  text,
  username,
  uuid,
} from "../src/contracts.ts";
import { usernameIssue, usernamePrefixPattern } from "../src/usernames.ts";
import { emojis } from "../src/model.ts";
import {
  admission,
  hashPassword,
  passwordIssue,
  sessions,
  verifyPassword,
  type Viewer,
} from "./auth.ts";
import { row, rows, transaction } from "./db.ts";
import { interestSet, readInterests, replaceInterests } from "./interests.ts";
import { publicationReceipt } from "./publication-receipts.ts";
import { privateOpportunityWindows } from "./opportunity-windows.ts";
import { createModeration } from "./moderation.ts";
import {
  isModerationRegistrationPaused,
  isModerationRestricted,
} from "./moderation-policy.ts";
import {
  createPrivateMessages,
  type PrivateMessagesSettings,
} from "./private-messages.ts";
import { isLocalPreviewOrigin } from "./preview-origin.ts";
import { profileScoreHidden, setProfileScoreHidden } from "./profile-score.ts";
import {
  channels,
  insertPost,
  feed,
  opportunityFeed,
  freezeOpportunityOrder,
  visibleOpportunitySlice,
  people,
  person,
  post,
} from "./social.ts";
import { visibleReplyPage } from "./reply-interaction-page.ts";
import { replyInteractionWrite } from "./reply-interaction-write.ts";
import { canReportReply } from "./reply-interactions.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const reportReason = z.object({
  reason: z
    .string()
    .trim()
    .refine(
      (value) => value.isWellFormed() && !value.includes("\0"),
      "Use valid text without null characters.",
    )
    .min(5)
    .max(500),
});
const credentials = z.object({ current: password, next: password });
const bool = z.object({ active: z.boolean() });
const opportunityQuery = z.strictObject({ page: feedQuery.shape.page });
const cursorRequest = z.strictObject({
  cursor: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
});
const profilePrivacy = z.strictObject({ hideScore: z.boolean() });
const postPrefs = z.object({
  saved: z.boolean().optional(),
  muted: z.boolean().optional(),
});
type Credential = { id: string; password: string | null };
export type NetworkBindings = {
  incoming?: { socket?: { remoteAddress?: string } };
};
type NetworkVariables = { network: string };

function fail(
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422,
  message: string,
): never {
  throw new HTTPException(status, { message });
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    fail(
      400,
      result.error.issues[0]?.message ?? "Check the information and try again.",
    );
  return result.data;
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  if (
    c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    fail(415, "Send an application/json request.");
  }
  const value: unknown = await c.req
    .json()
    .catch(() => fail(400, "That JSON could not be read."));
  return parse(schema, value);
}

function limited(c: Context, seconds: number) {
  return c.json(
    { error: "Too many attempts. Take a moment and try again." },
    429,
    { "Retry-After": String(seconds) },
  );
}

function account(viewer: Viewer) {
  const { id, username, bio, feedEnabled } = viewer;
  return { id, username, bio, feedEnabled };
}

export function createApp(
  db: DatabaseSync,
  origin: string,
  now = Date.now,
  breached?: ReadonlySet<string>,
  options: {
    anonymousPublishing?: boolean;
    betaPublicRegistration?: boolean;
    betaAnonymousPublishing?: boolean;
    opportunityFeedPreview?: boolean;
    stableOpportunityPreview?: boolean;
    moderationSecretSha256?: string | undefined;
    privateMessagesPreview?: PrivateMessagesSettings | undefined;
  } = {},
) {
  const app = new Hono<{
    Bindings: NetworkBindings;
    Variables: NetworkVariables;
  }>().basePath("/api/v1");
  const session = sessions(db, origin.startsWith("https:"), now);
  const limits = admission(now);
  const configuredOrigin = new URL(origin);
  const localEnrollment = isLocalPreviewOrigin(configuredOrigin);
  const hostedBeta = !localEnrollment && configuredOrigin.protocol === "https:";
  const hasDemoData = () =>
    Boolean(row(db, "SELECT 1 FROM metadata WHERE key = 'demo'"));
  // Public reads also expose demo data, even if both write gates are closed.
  if (!localEnrollment && hasDemoData())
    throw new Error("A demo database may only be served on a loopback origin.");

  // A TLS messaging rehearsal is deliberately not an enrollment path.
  // Existing isolated test accounts can still sign in with Secure cookies.
  const protectedMessagingRehearsal =
    !!options.privateMessagesPreview && configuredOrigin.protocol === "https:";
  const registrationAllowed =
    !protectedMessagingRehearsal &&
    (localEnrollment ||
      (hostedBeta && options.betaPublicRegistration === true));
  const registrationOpen = () =>
    registrationAllowed && !isModerationRegistrationPaused(db);
  // Keep the loopback switch separate from the hosted explicit opt-in. Old
  // servers do not recognize these write paths; never retry them as named.
  const anonymousPublishing =
    !protectedMessagingRehearsal &&
    (localEnrollment
      ? options.anonymousPublishing === true
      : hostedBeta && options.betaAnonymousPublishing === true);

  function requireViewer(c: Context) {
    const viewer = session.read(c);
    if (!viewer) fail(401, "Sign in to do that.");
    return viewer;
  }

  // Parse and validate before taking SQLite's writer lock. Read the session again
  // inside the transaction so logout, retirement and the write have one order.
  function write<T>(
    schema: z.ZodType<T>,
    apply: (c: Context, viewer: Viewer, input: T) => Response,
  ) {
    return async (c: Context) => {
      requireViewer(c);
      const input = await body(c, schema);
      return transaction(db, () => apply(c, requireViewer(c), input));
    };
  }

  function requirePublicParticipation(viewer: Viewer) {
    if (isModerationRestricted(db, viewer.id))
      fail(403, "Public participation is restricted for this identity.");
  }

  function visiblePost(c: Context, viewer: Viewer) {
    const id = parse(uuid, c.req.param("id"));
    const result = post(db, viewer.id, id);
    if (!result) fail(404, "That discussion is unavailable.");
    return result;
  }

  // Check ownership in the same transaction as the write, after visibility.
  // The public byline is for display, not authorization.
  const postOwnedBy = db.prepare(
    "SELECT 1 FROM posts WHERE id = ? AND author = ?",
  );

  // Both callers hold the authorized write transaction. Detach only the
  // selected threads so SQLite cascades from each post directly to its replies
  // without recursing through every generation of the reply tree.
  function deleteOwnedPosts(owner: string, postId: string | null) {
    const scope = postId === null ? "author = ?" : "author = ? AND id = ?";
    const keys = postId === null ? [owner] : [owner, postId];
    db.prepare(
      `UPDATE replies SET parent = NULL WHERE parent IS NOT NULL
       AND post IN (SELECT id FROM posts WHERE ${scope})`,
    ).run(...keys);
    db.prepare(`DELETE FROM posts WHERE ${scope}`).run(...keys);
  }

  // The selectors are internal, not request-supplied. Called inside write().
  function reportSubject(
    c: Context,
    viewer: Viewer,
    kind: "reply" | "account",
    id: string,
    reason: string,
  ) {
    const prior = row<{ reason: string }>(
      db,
      `SELECT reason FROM moderation_subject_reports WHERE reporter = ? AND ${kind} = ?`,
      viewer.id,
      id,
    );
    if (prior) {
      if (prior.reason !== reason)
        fail(409, "You already reported this item with a different reason.");
      return c.json({ ok: true }, 200);
    }
    const wait = limits.budget("reports", viewer.id, 5, 60 * minute);
    if (wait) return limited(c, wait);
    db.prepare(
      `INSERT INTO moderation_subject_reports(id, reporter, ${kind}, reason, created_at)
       VALUES (replace(?, '-', ''), ?, ?, ?, ?)`,
    ).run(randomUUID(), viewer.id, id, reason, now());
    return c.json({ ok: true }, 201);
  }

  function activeCredential(identity: string) {
    return row<Credential>(
      db,
      "SELECT id, password FROM identities WHERE id = ? AND deleted_at IS NULL",
      identity,
    );
  }

  function verifyCurrent(c: Context, viewer: Viewer, current: string) {
    const credential = activeCredential(viewer.id);
    return limits
      .login(
        c.get("network") ?? "local",
        session.browser(c),
        viewer.username,
        () => verifyPassword(credential?.password, current),
      )
      .then((result) => ({ ...result, credential }));
  }

  if (options.privateMessagesPreview && (!localEnrollment || hasDemoData()))
    throw new Error(
      "Private messaging preview needs a loopback origin and non-demo storage.",
    );
  const privateMessages = options.privateMessagesPreview
    ? createPrivateMessages(db, options.privateMessagesPreview, now, {
        requireViewer,
        verifyCurrent,
        currentPassword: (viewer) => activeCredential(viewer.id)?.password,
        limited,
      })
    : undefined;

  function target(c: Context, viewer: Viewer, allowBlocked: boolean) {
    const handle = parse(username, c.req.param("username"));
    const result = row<{ id: string; username: string }>(
      db,
      "SELECT id, username FROM identities WHERE username = ? AND deleted_at IS NULL",
      handle,
    );
    if (!result || (!allowBlocked && !person(db, viewer.id, handle)))
      fail(404, "That identity is unavailable.");
    if (result.id === viewer.id) fail(422, "Choose another identity.");
    return result;
  }

  app.use("*", async (c, next) => {
    c.set("network", c.env?.incoming?.socket?.remoteAddress ?? "local");
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "no-referrer");
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      c.req.header("origin") !== origin
    ) {
      fail(403, "This request came from another site.");
    }
    await next();
  });
  app.use(
    "*",
    bodyLimit({
      maxSize: 20_480,
      onError: () => fail(413, "This request is too large."),
    }),
  );
  app.use("*", async (c, next) => {
    const network = c.get("network") ?? "local";
    const viewer = session.read(c);
    const wait = ["GET", "HEAD"].includes(c.req.method)
      ? limits.budget("reads", network, 360, minute)
      : limits.budget(
          "writes",
          viewer?.id ?? network,
          viewer &&
            now() -
              (row<{ created: number }>(
                db,
                "SELECT created_at AS created FROM identities WHERE id = ?",
                viewer.id,
              )?.created ?? now()) >
              day
            ? 100
            : 35,
          minute,
        );
    if (wait) return limited(c, wait);
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof HTTPException)
      return c.json({ error: error.message }, error.status);
    console.error("Decognito API request failed.");
    return c.json(
      { error: "Something went wrong. Try again in a moment." },
      500,
    );
  });
  app.notFound((c) =>
    c.json({ error: "That address could not be found." }, 404),
  );

  if (
    options.moderationSecretSha256 !== undefined &&
    (localEnrollment || origin.startsWith("https:"))
  ) {
    app.route(
      "/admin",
      createModeration(db, origin, options.moderationSecretSha256, now, limits),
    );
  }

  if (privateMessages) app.route("/private/messages", privateMessages.app);
  else app.get("/private/messages/status", (c) => c.json({ enabled: false }));

  app.get("/status", (c) =>
    c.json({
      registrationOpen: registrationOpen(),
      anonymousPublishing,
      previewData: hasDemoData(),
    }),
  );
  app.get("/me", (c) => {
    const viewer = session.read(c);
    return c.json({ account: viewer ? account(viewer) : null });
  });

  app.post("/auth/register", async (c) => {
    if (!registrationOpen())
      fail(403, "New registrations are closed right now.");
    const input = await body(c, registration);
    if (session.read(c))
      fail(409, "Sign out before creating another identity.");
    const wait = limits.budget(
      "signup",
      c.get("network") ?? "local",
      5,
      60 * minute,
    );
    if (wait) return limited(c, wait);
    const issue =
      usernameIssue(input.username) ??
      passwordIssue(input.username, input.password, breached);
    if (issue) fail(422, issue);
    const digest = await limits.work(() => hashPassword(input.password));
    if (!digest) return limited(c, 2);
    const id = randomUUID();
    const token = transaction(db, () => {
      // A moderator may have paused enrollment during the password calculation.
      if (!registrationOpen())
        fail(403, "New registrations are closed right now.");
      const inserted = db
        .prepare(
          `INSERT INTO identities(id, username, password, created_at)
        SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM identities WHERE username = ?2)`,
        )
        .run(id, input.username, digest, now());
      if (!inserted.changes)
        fail(409, "This username is unavailable. Try another.");
      return session.create(id);
    });
    session.attach(c, token);
    return c.json(
      { account: { id, username: input.username, bio: "", feedEnabled: true } },
      201,
    );
  });

  app.post("/auth/login", async (c) => {
    const input = await body(c, names);
    if (session.read(c)) fail(409, "Sign out before switching identities.");
    const entry = row<Credential>(
      db,
      "SELECT id, password FROM identities WHERE username = ? AND deleted_at IS NULL",
      input.username,
    );
    const result = await limits.login(
      c.get("network") ?? "local",
      session.browser(c),
      input.username,
      () => verifyPassword(entry?.password, input.password),
    );
    if (result.wait) return limited(c, result.wait);
    if (!result.ok || !entry)
      fail(401, "That username and password didn’t match.");
    const token = transaction(db, () => {
      if (activeCredential(entry.id)?.password !== entry.password)
        fail(401, "That username and password didn’t match.");
      return session.create(entry.id);
    });
    session.attach(c, token);
    return c.json({ ok: true });
  });

  app.post("/auth/logout", (c) => {
    const viewer = session.read(c);
    if (viewer)
      db.prepare("DELETE FROM sessions WHERE id = ?").run(viewer.session);
    session.clear(c);
    return c.json({ ok: true });
  });

  app.put(
    "/me",
    write(settingsInput, (c, viewer, input) => {
      // A restriction prevents new public text, not removing your old bio.
      if (input.bio) requirePublicParticipation(viewer);
      db.prepare(
        "UPDATE identities SET bio = COALESCE(?, bio), feed_enabled = COALESCE(?, feed_enabled) WHERE id = ?",
      ).run(
        input.bio ?? null,
        input.feedEnabled === undefined ? null : Number(input.feedEnabled),
        viewer.id,
      );
      return c.json({ account: { ...account(viewer), ...input } });
    }),
  );

  app.get("/me/interests", (c) => {
    const interests = transaction(
      db,
      () => readInterests(db, requireViewer(c).id),
      "read",
    );
    return c.json({ interests });
  });
  app.put(
    "/me/interests",
    write(interestSet, (c, viewer, { interests }) => {
      if (!replaceInterests(db, viewer.id, interests))
        fail(422, "Choose existing channels.");
      return c.json({ interests: readInterests(db, viewer.id) });
    }),
  );

  app.get("/me/profile-privacy", (c) => {
    const viewer = requireViewer(c);
    return c.json({ hideScore: profileScoreHidden(db, viewer.id) });
  });
  app.put(
    "/me/profile-privacy",
    write(profilePrivacy, (c, viewer, { hideScore }) => {
      setProfileScoreHidden(db, viewer.id, hideScore);
      return c.json({ hideScore });
    }),
  );

  app.get("/me/sessions", (c) => {
    const viewer = requireViewer(c);
    const list = rows<{ id: string; createdAt: number; expiresAt: number }>(
      db,
      "SELECT id, created_at AS createdAt, expires_at AS expiresAt FROM sessions WHERE identity_id = ? AND expires_at > ? ORDER BY created_at DESC",
      viewer.id,
      now(),
    );
    return c.json({
      sessions: list.map((item) => ({
        ...item,
        current: item.id === viewer.session,
      })),
    });
  });

  app.delete("/me/sessions/:id", (c) =>
    transaction(db, () => {
      const viewer = requireViewer(c);
      const id = parse(uuid, c.req.param("id"));
      const result = db
        .prepare("DELETE FROM sessions WHERE identity_id = ? AND id = ?")
        .run(viewer.id, id);
      if (!result.changes) fail(404, "That session is unavailable.");
      if (viewer.session === id) session.clear(c);
      return c.json({ ok: true });
    }),
  );

  app.put("/me/password", async (c) => {
    const viewer = requireViewer(c);
    const input = await body(c, credentials);
    const issue = passwordIssue(viewer.username, input.next, breached);
    if (issue) fail(422, issue);
    const result = await verifyCurrent(c, viewer, input.current);
    if (result.wait) return limited(c, result.wait);
    if (!result.ok || !result.credential)
      fail(401, "The current password didn’t match.");
    const digest = await limits.work(() => hashPassword(input.next));
    if (!digest) return limited(c, 2);
    const token = transaction(db, () => {
      if (session.read(c)?.session !== viewer.session)
        fail(401, "Sign in again.");
      const changed = db
        .prepare(
          "UPDATE identities SET password = ? WHERE id = ? AND password = ?",
        )
        .run(digest, viewer.id, result.credential?.password ?? null);
      if (!changed.changes) fail(409, "The password changed. Sign in again.");
      db.prepare("DELETE FROM sessions WHERE identity_id = ?").run(viewer.id);
      return session.create(viewer.id);
    });
    session.attach(c, token);
    return c.json({ ok: true });
  });

  app.delete("/me", async (c) => {
    const viewer = requireViewer(c);
    const input = await body(c, z.object({ password }));
    const result = await verifyCurrent(c, viewer, input.password);
    if (result.wait) return limited(c, result.wait);
    if (!result.ok) fail(401, "The current password didn’t match.");
    transaction(db, () => {
      if (
        session.read(c)?.session !== viewer.session ||
        activeCredential(viewer.id)?.password !== result.credential?.password
      ) {
        fail(401, "Sign in again.");
      }
      for (const table of [
        "sessions",
        "channel_settings",
        "votes",
        "reactions",
        "post_settings",
        "poll_votes",
        "hidden_profile_scores",
        "moderation_restricted_identities",
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE identity_id = ?`).run(viewer.id);
      }
      for (const table of ["friends", "blocks"]) {
        db.prepare(`DELETE FROM ${table} WHERE owner = ? OR target = ?`).run(
          viewer.id,
          viewer.id,
        );
      }
      db.prepare("DELETE FROM post_requests WHERE author = ?").run(viewer.id);
      db.prepare("DELETE FROM reply_requests WHERE author = ?").run(viewer.id);
      db.prepare("DELETE FROM reports WHERE reporter = ?").run(viewer.id);
      deleteOwnedPosts(viewer.id, null);
      db.prepare(
        "UPDATE replies SET body = '', deleted_at = ? WHERE author = ? AND deleted_at IS NULL",
      ).run(now(), viewer.id);
      db.prepare(
        "UPDATE identities SET password = NULL, bio = '', deleted_at = ?, created_at = 0, feed_enabled = 1 WHERE id = ?",
      ).run(now(), viewer.id);
    });
    session.clear(c);
    return c.json({ ok: true });
  });

  app.get("/channels", (c) =>
    c.json({ channels: channels(db, session.read(c)?.id ?? "") }),
  );
  app.put(
    "/channels/:slug",
    write(channelInput, (c, viewer, input) => {
      const channel = parse(slug, c.req.param("slug"));
      const current = row<{
        subscribed: number;
        pinned: number;
        muted: number;
      }>(
        db,
        `SELECT COALESCE(s.subscribed,0) AS subscribed, COALESCE(s.pinned,0) AS pinned,
                COALESCE(s.muted,0) AS muted
         FROM channels c LEFT JOIN channel_settings s ON s.channel = c.slug AND s.identity_id = ?
         WHERE c.slug = ?`,
        viewer.id,
        channel,
      );
      if (!current) fail(404, "That channel is unavailable.");
      const subscribed = Number(input.subscribed ?? current.subscribed);
      const pinned = Number(input.pinned ?? current.pinned);
      const muted = Number(input.muted ?? current.muted);
      if (!(subscribed || pinned || muted)) {
        db.prepare(
          "DELETE FROM channel_settings WHERE identity_id = ? AND channel = ?",
        ).run(viewer.id, channel);
      } else if (
        subscribed !== current.subscribed ||
        pinned !== current.pinned ||
        muted !== current.muted
      ) {
        db.prepare(
          `INSERT INTO channel_settings(identity_id, channel, subscribed, pinned, muted) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(identity_id,channel) DO UPDATE SET
             subscribed = excluded.subscribed, pinned = excluded.pinned, muted = excluded.muted`,
        ).run(viewer.id, channel, subscribed, pinned, muted);
      }
      return c.json({ ok: true });
    }),
  );

  app.get("/people", (c) => {
    const q = parse(
      z.string().regex(usernamePrefixPattern).toLowerCase(),
      c.req.query("q") ?? "",
    );
    return c.json({ people: people(db, session.read(c)?.id ?? "", q) });
  });
  app.get("/people/:username", (c) => {
    const match = person(
      db,
      session.read(c)?.id ?? "",
      parse(username, c.req.param("username")),
    );
    if (!match) fail(404, "That identity is unavailable.");
    return c.json({ person: match });
  });
  app.post(
    "/people/:username/reports",
    write(reportReason, (c, viewer, { reason }) => {
      const subject = target(c, viewer, false);
      // An outbound block permits some public profile metadata to remain
      // visible; it does not permit filing a new direct account report.
      const profile = person(db, viewer.id, subject.username);
      if (!profile || profile.blocked)
        fail(404, "That identity is unavailable.");
      return reportSubject(c, viewer, "account", subject.id, reason);
    }),
  );
  app.put(
    "/people/:username/friend",
    write(bool, (c, viewer, { active }) => {
      const match = target(c, viewer, false);
      if (active) {
        requirePublicParticipation(viewer);
        if (
          row(
            db,
            "SELECT 1 FROM blocks WHERE owner = ? AND target = ?",
            viewer.id,
            match.id,
          )
        )
          fail(409, "Unblock this identity first.");
        db.prepare(
          "INSERT INTO friends VALUES (?, ?) ON CONFLICT DO NOTHING",
        ).run(viewer.id, match.id);
      } else
        db.prepare("DELETE FROM friends WHERE owner = ? AND target = ?").run(
          viewer.id,
          match.id,
        );
      return c.json({ ok: true });
    }),
  );
  app.put(
    "/people/:username/block",
    write(bool, (c, viewer, { active }) => {
      const match = target(c, viewer, true);
      if (active) {
        db.prepare(
          "INSERT INTO blocks VALUES (?, ?) ON CONFLICT DO NOTHING",
        ).run(viewer.id, match.id);
        db.prepare(
          "DELETE FROM friends WHERE (owner = ?1 AND target = ?2) OR (owner = ?2 AND target = ?1)",
        ).run(viewer.id, match.id);
        privateMessages?.invalidatePair(viewer.id, match.id);
      } else
        db.prepare("DELETE FROM blocks WHERE owner = ? AND target = ?").run(
          viewer.id,
          match.id,
        );
      return c.json({ ok: true });
    }),
  );

  app.get("/posts", (c) => {
    const viewer = session.read(c);
    const filters = parse(feedQuery, c.req.query());
    if (!viewer && ["saved", "friends"].includes(filters.view))
      fail(401, "Sign in to see this feed.");
    return c.json(feed(db, viewer?.id ?? "", filters, now()));
  });

  if (localEnrollment && options.opportunityFeedPreview === true) {
    app.get("/preview/interests/opportunity", (c) => {
      return transaction(
        db,
        () => {
          const viewer = requireViewer(c);
          if (!viewer.feedEnabled) fail(403, "Your feed is off.");
          const { page } = parse(opportunityQuery, c.req.query());
          return c.json(opportunityFeed(db, viewer.id, page, now()));
        },
        "read",
      );
    });

    const windows =
      options.stableOpportunityPreview === true
        ? privateOpportunityWindows(db)
        : undefined;
    if (windows)
      app.post("/preview/interests/opportunity/continue", async (c) => {
        requireViewer(c);
        if (new URL(c.req.url).search)
          fail(400, "Send a continuation in the JSON body.");
        const { cursor } = await body(c, cursorRequest);
        return transaction(
          db,
          () => {
            const viewer = requireViewer(c);
            if (!viewer.feedEnabled) fail(403, "Your feed is off.");
            const current = now();
            const stale = () =>
              fail(409, "This preview has ended. Start a new one.");
            if (cursor) {
              const handle = windows.lookup(viewer, cursor);
              if (!handle) return stale();
              const { posts, next } = visibleOpportunitySlice(
                db,
                viewer.id,
                handle.window.ids,
                handle.from,
                current,
              );
              // A busy synchronous query can cross the lifetime boundary before the response is built.
              requireViewer(c);
              if (!windows.live(handle.window)) return stale();
              return c.json({
                posts,
                cursor: windows.after(handle.window, next),
              });
            }
            // A new start invalidates this session’s prior window, including when the new page is empty.
            windows.reset(viewer.session);
            const ids = freezeOpportunityOrder(db, viewer.id, current);
            if (ids.some((id) => id.length > 64)) return stale();
            const { posts, next } = visibleOpportunitySlice(
              db,
              viewer.id,
              ids,
              0,
              current,
            );
            requireViewer(c);
            if (next === undefined) return c.json({ posts, cursor: null });
            const window = windows.open(viewer, ids);
            if (!window) return limited(c, 60);
            return c.json({ posts, cursor: windows.after(window, next) });
          },
          "read",
        );
      });
  }

  function publishPost(anonymous: boolean) {
    return write(postInput, (c, viewer, input) => {
      requirePublicParticipation(viewer);
      if (anonymous && !input.requestId)
        fail(400, "A request ID is required for anonymous publishing.");
      const current = now();
      // Preserve hashes of existing named receipts issued before v5. An
      // anonymous receipt cannot compare equal to the legacy object encoding.
      const receipt = publicationReceipt(
        db,
        "post",
        viewer.id,
        input.requestId,
        anonymous ? ["anonymous", input] : input,
        current,
      );
      if (receipt?.id) return c.json({ id: receipt.id }, 200);
      const available = new Set(
        channels(db, viewer.id).map((channel) => channel.slug),
      );
      if (input.channels.some((channel) => !available.has(channel)))
        fail(422, "Choose an existing channel.");
      if (
        input.closesAt &&
        (Date.parse(input.closesAt) <= now() ||
          Date.parse(input.closesAt) > now() + 365 * day)
      ) {
        fail(422, "Choose a closing time within the next year.");
      }
      const wait = limits.budget("posts", viewer.id, 8, 10 * minute);
      if (wait) return limited(c, wait);
      const id = insertPost(db, viewer.id, input, current, anonymous);
      receipt?.record(id);
      return c.json({ id }, 201);
    });
  }
  app.post("/posts", publishPost(false));
  if (anonymousPublishing) app.post("/anonymous/posts", publishPost(true));

  app.get("/posts/:id", (c) => {
    const match = post(
      db,
      session.read(c)?.id ?? "",
      parse(uuid, c.req.param("id")),
    );
    if (!match) fail(404, "That discussion is unavailable.");
    return c.json({ post: match });
  });
  app.put(
    "/posts/:id",
    write(postEdit, (c, viewer, input) => {
      requirePublicParticipation(viewer);
      const match = visiblePost(c, viewer);
      if (!postOwnedBy.get(match.id, viewer.id))
        fail(403, "You can only edit your own posts.");
      if (match.type === "Poll" && match.title !== input.title)
        fail(422, "Poll questions stay fixed after posting.");
      if (input.solved && !["Question", "Help"].includes(match.type))
        fail(422, "Only questions and help posts can be marked solved.");
      db.prepare(
        "UPDATE posts SET title = ?, body = ?, context = ?, solved = COALESCE(?, solved), edited_at = ? WHERE id = ? AND author = ?",
      ).run(
        input.title,
        input.body,
        input.context,
        input.solved === undefined ? null : Number(input.solved),
        now(),
        match.id,
        viewer.id,
      );
      return c.json({ ok: true });
    }),
  );
  app.delete("/posts/:id", (c) =>
    transaction(db, () => {
      const viewer = requireViewer(c);
      const id = parse(uuid, c.req.param("id"));
      // A moderation decision must not erase the author's ability to delete.
      // For other users, preserve the ordinary visibility and ownership errors.
      if (!postOwnedBy.get(id, viewer.id)) {
        visiblePost(c, viewer);
        fail(403, "You can only delete your own posts.");
      }
      deleteOwnedPosts(viewer.id, id);
      return c.json({ ok: true });
    }),
  );
  app.put(
    "/posts/:id/vote",
    write(
      z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }),
      (c, viewer, { value }) => {
        requirePublicParticipation(viewer);
        const match = visiblePost(c, viewer);
        if (postOwnedBy.get(match.id, viewer.id))
          fail(422, "You can’t vote on your own post.");
        if (value)
          db.prepare(
            "INSERT INTO votes VALUES (?, ?, ?) ON CONFLICT(identity_id, post) DO UPDATE SET value = excluded.value",
          ).run(viewer.id, match.id, value);
        else
          db.prepare(
            "DELETE FROM votes WHERE identity_id = ? AND post = ?",
          ).run(viewer.id, match.id);
        return c.json({ ok: true });
      },
    ),
  );
  app.put(
    "/posts/:id/reaction",
    write(
      bool.extend({ emoji: z.enum(emojis) }),
      (c, viewer, { emoji, active }) => {
        requirePublicParticipation(viewer);
        const match = visiblePost(c, viewer);
        if (active)
          db.prepare(
            "INSERT INTO reactions VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
          ).run(viewer.id, match.id, emoji);
        else
          db.prepare(
            "DELETE FROM reactions WHERE identity_id = ? AND post = ? AND emoji = ?",
          ).run(viewer.id, match.id, emoji);
        return c.json({ ok: true });
      },
    ),
  );
  app.put(
    "/posts/:id/choices",
    write(
      z.object({ position: z.number().int().min(0).max(5) }),
      (c, viewer, { position }) => {
        requirePublicParticipation(viewer);
        const match = visiblePost(c, viewer);
        if (
          match.type !== "Poll" ||
          !match.poll.some((option) => option.position === position)
        )
          fail(422, "That option is unavailable.");
        if (match.closesAt !== null && match.closesAt <= now())
          fail(409, "Voting has closed.");
        db.prepare(
          "INSERT INTO poll_votes VALUES (?, ?, ?) ON CONFLICT(identity_id, post) DO UPDATE SET position = excluded.position",
        ).run(viewer.id, match.id, position);
        return c.json({ ok: true });
      },
    ),
  );
  app.put(
    "/posts/:id/preferences",
    write(postPrefs, (c, viewer, { saved, muted }) => {
      const match = visiblePost(c, viewer);
      const nextSaved = saved ?? match.saved;
      const nextMuted = muted ?? match.muted;
      // No private user-discussion association is needed when neither choice is active.
      if (!nextSaved && !nextMuted) {
        db.prepare(
          "DELETE FROM post_settings WHERE identity_id = ? AND post = ?",
        ).run(viewer.id, match.id);
      } else if (nextSaved !== match.saved || nextMuted !== match.muted) {
        db.prepare(
          `INSERT INTO post_settings(identity_id, post, saved, muted) VALUES (?, ?, ?, ?)
           ON CONFLICT(identity_id, post) DO UPDATE SET saved = excluded.saved, muted = excluded.muted`,
        ).run(viewer.id, match.id, Number(nextSaved), Number(nextMuted));
      }
      return c.json({ ok: true });
    }),
  );
  app.post(
    "/posts/:id/reports",
    write(reportReason, (c, viewer, { reason }) => {
      const match = visiblePost(c, viewer);
      const prior = row<{ reason: string }>(
        db,
        "SELECT reason FROM reports WHERE reporter = ? AND post = ?",
        viewer.id,
        match.id,
      );
      if (prior) {
        if (prior.reason !== reason)
          fail(
            409,
            "You already reported this discussion with a different reason.",
          );
        return c.json({ ok: true }, 200);
      }
      const wait = limits.budget("reports", viewer.id, 5, 60 * minute);
      if (wait) return limited(c, wait);
      db.prepare("INSERT INTO reports VALUES (?, ?, ?, ?)").run(
        viewer.id,
        match.id,
        reason,
        now(),
      );
      return c.json({ ok: true }, 201);
    }),
  );
  app.get("/posts/:id/replies", (c) => {
    const id = parse(uuid, c.req.param("id"));
    const page = parse(
      z.coerce.number().int().min(1).max(50),
      c.req.query("page") ?? "1",
    );
    const result = visibleReplyPage(db, id, page, () => session.read(c)?.id);
    if (!result) fail(404, "That discussion is unavailable.");
    return c.json(result);
  });
  app.post(
    "/posts/:id/replies/:reply/reports",
    write(reportReason, (c, viewer, { reason }) => {
      const target = {
        post: parse(uuid, c.req.param("id")),
        reply: parse(uuid, c.req.param("reply")),
      };
      if (!canReportReply(db, target, viewer.id))
        fail(404, "That reply is unavailable.");
      return reportSubject(c, viewer, "reply", target.reply, reason);
    }),
  );
  for (const kind of ["vote", "reaction"] as const) {
    app.put(
      `/posts/:id/replies/:reply/${kind}`,
      replyInteractionWrite(
        db,
        kind,
        (c) => session.read(c)?.id,
        (c) => body(c, z.unknown()),
      ),
    );
  }
  function publishReply(anonymous: boolean) {
    return write(replyInput, (c, viewer, input) => {
      requirePublicParticipation(viewer);
      if (anonymous && !input.requestId)
        fail(400, "A request ID is required for anonymous publishing.");
      const match = visiblePost(c, viewer);
      if (
        input.parent &&
        !row(
          db,
          `SELECT 1 FROM replies r WHERE r.post = ? AND r.id = ? AND r.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (owner = ?3 AND target = r.author) OR (target = ?3 AND owner = r.author))`,
          match.id,
          input.parent,
          viewer.id,
        )
      ) {
        fail(422, "That reply is unavailable.");
      }
      const current = now();
      const receipt = publicationReceipt(
        db,
        "reply",
        viewer.id,
        input.requestId,
        [match.id, anonymous ? "anonymous" : "named", input],
        current,
      );
      if (receipt?.id) return c.json({ id: receipt.id }, 200);
      const id = randomUUID();
      db.prepare(
        "INSERT INTO replies(id, post, parent, author, body, created_at, anonymous) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        match.id,
        input.parent ?? null,
        viewer.id,
        input.body,
        current,
        Number(anonymous),
      );
      receipt?.record(id);
      return c.json({ id }, 201);
    });
  }
  app.post("/posts/:id/replies", publishReply(false));
  if (anonymousPublishing)
    app.post("/anonymous/posts/:id/replies", publishReply(true));

  app.put(
    "/posts/:id/replies/:reply",
    write(z.strictObject({ body: text(2000) }), (c, viewer, input) => {
      requirePublicParticipation(viewer);
      const match = visiblePost(c, viewer);
      const id = parse(uuid, c.req.param("reply"));
      const changed = db
        .prepare(
          "UPDATE replies SET body = ?, edited_at = ? WHERE post = ? AND id = ? AND author = ? AND deleted_at IS NULL",
        )
        .run(input.body, now(), match.id, id, viewer.id);
      if (!changed.changes) fail(404, "That reply is unavailable.");
      return c.json({ ok: true });
    }),
  );
  app.delete("/posts/:id/replies/:reply", (c) =>
    transaction(db, () => {
      const viewer = requireViewer(c);
      const postId = parse(uuid, c.req.param("id"));
      const id = parse(uuid, c.req.param("reply"));
      // Authorization comes from exact ownership, including in a removed thread.
      const changed = db
        .prepare(
          "UPDATE replies SET body = '', deleted_at = ? WHERE post = ? AND id = ? AND author = ? AND deleted_at IS NULL",
        )
        .run(now(), postId, id, viewer.id);
      if (!changed.changes) fail(404, "That reply is unavailable.");
      return c.json({ ok: true });
    }),
  );

  return Object.assign(app, {
    closePrivateMessages: () => privateMessages?.close(),
  });
}
