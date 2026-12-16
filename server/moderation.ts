import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { admission } from "./auth.ts";
import { row, rows, transaction } from "./db.ts";
import {
  isModerationRegistrationPaused,
  isModerationRestricted,
} from "./moderation-policy.ts";
import { username, uuid } from "../src/contracts.ts";

const sessionSeconds = 15 * 60;
const minute = 60_000;
const tokenShape = /^[A-Za-z0-9_-]{43}$/;
const sha256 = (value: string) => createHash("sha256").update(value).digest();
const credential = z.string().regex(tokenShape);
const decisionReason = z
  .string()
  .trim()
  .min(5)
  .max(500)
  .refine((value) => value.isWellFormed() && !value.includes("\0"));
const caseId = z.string().regex(/^[a-f0-9]{32}$/);
const signIn = z.strictObject({ secret: credential });
const decide = z.strictObject({
  action: z.enum(["dismiss", "remove", "reopen"]),
  secret: credential,
  reason: decisionReason,
});
const decideSubject = z.strictObject({
  action: z.enum(["dismiss", "reopen"]),
  secret: credential,
  reason: decisionReason,
});
const confirmAction = z.strictObject({
  secret: credential,
  reason: decisionReason,
});
const registration = z.strictObject({
  paused: z.boolean(),
  reason: decisionReason,
  secret: credential,
});
type ModerationAction =
  | "dismiss"
  | "remove"
  | "reopen"
  | "restore-post"
  | "restrict-account"
  | "reinstate-account"
  | "pause-registration"
  | "resume-registration";
type SubjectKind = "reply" | "account";
type SubjectState = "pending" | "dismissed";
type SubjectRow = {
  id: string;
  kind: SubjectKind;
  state: SubjectState;
  reason: string;
  createdAt: number;
  title: string;
  body: string;
  byline: string;
  accountRestricted: number | null;
};

type CaseState = "pending" | "dismissed" | "removed";
type CaseRow = {
  id: string;
  state: CaseState;
  reason: string;
  createdAt: number;
  postId: string;
  title: string;
  body: string;
  byline: string;
  removed: number;
  accountRestricted: number | null;
};

function fail(
  status: 400 | 401 | 403 | 404 | 409 | 415,
  message: string,
): never {
  throw new HTTPException(status, { message });
}

async function adminBody<T>(c: Context, schema: z.ZodType<T>) {
  if (
    c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  )
    fail(415, "Send an application/json request.");
  const result = schema.safeParse(await c.req.json().catch(() => null));
  if (!result.success)
    fail(400, "Check the required information and try again.");
  return result.data;
}

/** No ordinary user account or public API token can acquire this role. */
export function createModeration(
  db: DatabaseSync,
  origin: string,
  secretSha256: string,
  now: () => number,
  limits: ReturnType<typeof admission>,
) {
  if (!/^[a-f0-9]{64}$/.test(secretSha256))
    throw new Error(
      "The moderation credential digest must be 64 lowercase hexadecimal characters.",
    );
  const expected = Buffer.from(secretSha256, "hex");
  const secure = origin.startsWith("https:");
  const name = secure ? "__Host-decognito-admin" : "decognito-admin-preview";
  const cookie = {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Strict" as const,
  };
  let active: { digest: Buffer; expiresAt: number } | undefined;
  const app = new Hono<{ Variables: { network: string } }>();

  function authenticated(c: Context) {
    const token = getCookie(c, name);
    return Boolean(
      active &&
      active.expiresAt > now() &&
      token &&
      tokenShape.test(token) &&
      timingSafeEqual(active.digest, sha256(token)),
    );
  }

  function requireAdmin(c: Context) {
    if (!authenticated(c)) fail(401, "Sign in to moderation again.");
  }

  function requireSecret(secret: string) {
    if (
      Buffer.from(secret, "base64url").toString("base64url") !== secret ||
      !timingSafeEqual(expected, sha256(secret))
    )
      fail(401, "The moderation credential did not match.");
  }

  function credentialLimit(c: Context) {
    // The configured socket boundary is inherited from the ordinary API.
    // Deriving this from request headers permits an untrusted proxy to defeat it.
    const wait = limits.budget(
      "admin-credential",
      c.get("network") ?? "local",
      10,
      minute,
    );
    if (wait)
      return c.json({ error: "Wait before trying moderation again." }, 429, {
        "Retry-After": String(wait),
      });
  }

  function audit(
    action: ModerationAction,
    caseRef: string | null,
    reason: string,
    post: string | null = null,
    subjectKind: SubjectKind | null = null,
  ) {
    db.prepare(
      "INSERT INTO moderation_audit(action, case_id, post, reason, created_at, subject_kind) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(action, caseRef, post, reason, now(), subjectKind);
  }

  // Every privileged endpoint has explicit authorization. No ambient admin authority
  // is exposed outside this mounted application.
  app.get("/session", (c) => c.json({ authenticated: authenticated(c) }));
  app.post("/session", async (c) => {
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const { secret } = await adminBody(c, signIn);
    requireSecret(secret);
    const token = randomBytes(32).toString("base64url");
    active = {
      digest: sha256(token),
      expiresAt: now() + sessionSeconds * 1000,
    };
    setCookie(c, name, token, { ...cookie, maxAge: sessionSeconds });
    return c.json({ authenticated: true });
  });

  app.delete("/session", (c) => {
    requireAdmin(c);
    active = undefined;
    deleteCookie(c, name, cookie);
    return c.json({ authenticated: false });
  });

  app.get("/reports", (c) => {
    requireAdmin(c);
    const cursor = caseId.optional().safeParse(c.req.query("before"));
    if (!cursor.success) fail(400, "That report page is unavailable.");
    return transaction(
      db,
      () => {
        const anchor = cursor.data
          ? row<{ id: string; createdAt: number }>(
              db,
              `SELECT mc.id, r.created_at AS createdAt FROM moderation_cases mc
             JOIN reports r ON r.reporter = mc.reporter AND r.post = mc.post WHERE mc.id = ?`,
              cursor.data,
            )
          : undefined;
        if (cursor.data && !anchor)
          fail(404, "That report page is unavailable.");
        const list = rows<CaseRow>(
          db,
          `SELECT mc.id, mc.state, r.reason, r.created_at AS createdAt, p.id AS postId, p.title, p.body,
          CASE WHEN p.anonymous = 1 THEN 'nobody' ELSE u.username END AS byline,
          (h.post IS NOT NULL) AS removed,
          CASE WHEN p.anonymous = 1 OR u.deleted_at IS NOT NULL THEN NULL ELSE EXISTS
            (SELECT 1 FROM moderation_restricted_identities m WHERE m.identity_id = p.author) END AS accountRestricted
          FROM reports r JOIN moderation_cases mc ON mc.reporter = r.reporter AND mc.post = r.post
          JOIN posts p ON p.id = r.post JOIN identities u ON u.id = p.author
          LEFT JOIN moderation_hidden_posts h ON h.post = p.id
          WHERE ?1 IS NULL OR (r.created_at, mc.id) < (?1, ?2)
          ORDER BY r.created_at DESC, mc.id DESC LIMIT 26`,
          anchor?.createdAt ?? null,
          anchor?.id ?? null,
        );
        return c.json({
          reports: list.slice(0, 25).map((item) => ({
            id: item.id,
            state: item.state,
            reason: item.reason,
            createdAt: item.createdAt,
            post: {
              id: item.postId,
              title: item.title,
              body: item.body,
              byline: item.byline,
              removed: Boolean(item.removed),
              accountRestricted:
                item.accountRestricted === null
                  ? null
                  : Boolean(item.accountRestricted),
            },
          })),
          next: list.length > 25 ? (list[24]?.id ?? null) : null,
        });
      },
      "read",
    );
  });

  app.get("/subject-reports", (c) => {
    requireAdmin(c);
    const cursor = caseId.optional().safeParse(c.req.query("before"));
    if (!cursor.success) fail(400, "That report page is unavailable.");
    return transaction(
      db,
      () => {
        const anchor = cursor.data
          ? row<{ id: string; createdAt: number }>(
              db,
              "SELECT id, created_at AS createdAt FROM moderation_subject_reports WHERE id = ?",
              cursor.data,
            )
          : undefined;
        if (cursor.data && !anchor)
          fail(404, "That report page is unavailable.");
        const list = rows<SubjectRow>(
          db,
          `SELECT m.id, CASE WHEN m.reply IS NULL THEN 'account' ELSE 'reply' END AS kind,
         m.state, m.reason, m.created_at AS createdAt,
         CASE WHEN m.reply IS NULL THEN 'Public profile' ELSE p.title END AS title,
         CASE WHEN m.reply IS NULL THEN u.bio ELSE r.body END AS body,
         CASE WHEN r.anonymous = 1 THEN 'nobody' ELSE u.username END AS byline,
         CASE WHEN r.anonymous = 1 THEN NULL ELSE EXISTS (
           SELECT 1 FROM moderation_restricted_identities ra WHERE ra.identity_id = u.id
         ) END AS accountRestricted
         FROM moderation_subject_reports m
         LEFT JOIN replies r ON r.id = m.reply
         LEFT JOIN posts p ON p.id = r.post
         JOIN identities u ON u.id = COALESCE(m.account, r.author)
         WHERE u.deleted_at IS NULL AND (m.reply IS NULL OR r.deleted_at IS NULL)
           AND (?1 IS NULL OR (m.created_at, m.id) < (?1, ?2))
         ORDER BY m.created_at DESC, m.id DESC LIMIT 26`,
          anchor?.createdAt ?? null,
          anchor?.id ?? null,
        );
        return c.json({
          reports: list
            .slice(0, 25)
            .map(
              ({
                id,
                kind,
                state,
                reason,
                createdAt,
                title,
                body,
                byline,
                accountRestricted,
              }) => ({
                id,
                kind,
                state,
                reason,
                createdAt,
                target: {
                  title,
                  body,
                  byline,
                  accountRestricted:
                    accountRestricted === null
                      ? null
                      : Boolean(accountRestricted),
                },
              }),
            ),
          next: list.length > 25 ? (list[24]?.id ?? null) : null,
        });
      },
      "read",
    );
  });

  app.post("/subject-reports/:id/decision", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const id = caseId.safeParse(c.req.param("id"));
    if (!id.success) fail(404, "That report is unavailable.");
    const { action, secret, reason } = await adminBody(c, decideSubject);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      const item = row<{ state: SubjectState; kind: SubjectKind }>(
        db,
        "SELECT state, CASE WHEN reply IS NULL THEN 'account' ELSE 'reply' END AS kind FROM moderation_subject_reports WHERE id = ?",
        id.data,
      );
      if (!item) fail(404, "That report is unavailable.");
      if ((item.state === "pending") === (action === "reopen"))
        fail(409, "Refresh the report before changing its decision.");
      const state = action === "reopen" ? "pending" : "dismissed";
      db.prepare(
        "UPDATE moderation_subject_reports SET state = ? WHERE id = ?",
      ).run(state, id.data);
      audit(action, id.data, reason, null, item.kind);
      return c.json({ ok: true, state });
    });
  });

  app.post("/subject-reports/:id/restrict-account", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const id = caseId.safeParse(c.req.param("id"));
    if (!id.success) fail(404, "That report is unavailable.");
    const { secret, reason } = await adminBody(c, confirmAction);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      // Only subjects with an existing named public byline are actionable.
      // Anonymous replies do not turn into an identity under moderator review.
      const subject = row<{ id: string; kind: SubjectKind }>(
        db,
        `SELECT u.id, CASE WHEN m.reply IS NULL THEN 'account' ELSE 'reply' END AS kind
         FROM moderation_subject_reports m LEFT JOIN replies r ON r.id = m.reply
         JOIN identities u ON u.id = COALESCE(m.account, r.author)
         WHERE m.id = ? AND u.deleted_at IS NULL
         AND (m.reply IS NULL OR (r.anonymous = 0 AND r.deleted_at IS NULL))`,
        id.data,
      );
      if (!subject) fail(404, "That account is unavailable for this action.");
      if (isModerationRestricted(db, subject.id))
        fail(409, "That account is already restricted.");
      db.prepare(
        "INSERT INTO moderation_restricted_identities(identity_id, restricted_at) VALUES (?, ?)",
      ).run(subject.id, now());
      audit("restrict-account", id.data, reason, null, subject.kind);
      return c.json({ ok: true });
    });
  });

  app.get("/history", (c) => {
    requireAdmin(c);
    return c.json({
      actions: rows<{
        id: number;
        action: ModerationAction;
        reason: string;
        createdAt: number;
        postId: string | null;
        postRemoved: number;
        subjectKind: SubjectKind | null;
      }>(
        db,
        `SELECT a.id, a.action, a.reason, a.created_at AS createdAt, a.post AS postId, a.subject_kind AS subjectKind,
         (h.post IS NOT NULL) AS postRemoved FROM moderation_audit a LEFT JOIN moderation_hidden_posts h
         ON h.post = a.post WHERE a.id > 0 ORDER BY a.id DESC LIMIT 50`,
      ).map(({ postRemoved, ...event }) => ({
        ...event,
        postRemoved: Boolean(postRemoved),
      })),
    });
  });

  app.post("/reports/:id/decision", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const id = caseId.safeParse(c.req.param("id"));
    if (!id.success) fail(404, "That report is unavailable.");
    const { action, secret, reason } = await adminBody(c, decide);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      const item = row<{ state: CaseState; post: string }>(
        db,
        "SELECT state, post FROM moderation_cases WHERE id = ?",
        id.data,
      );
      if (!item) fail(404, "That report is unavailable.");
      if ((item.state === "pending") === (action === "reopen"))
        fail(409, "Refresh the report before changing its decision.");
      const state =
        action === "reopen"
          ? "pending"
          : action === "dismiss"
            ? "dismissed"
            : "removed";
      if (action === "remove") {
        const inserted = db
          .prepare(
            "INSERT INTO moderation_hidden_posts(post, source_case) VALUES (?, ?) ON CONFLICT (post) DO NOTHING",
          )
          .run(item.post, id.data);
        if (!inserted.changes) fail(409, "This discussion is already removed.");
      }
      if (action === "reopen" && item.state === "removed")
        db.prepare(
          "DELETE FROM moderation_hidden_posts WHERE post = ? AND source_case = ?",
        ).run(item.post, id.data);
      db.prepare("UPDATE moderation_cases SET state = ? WHERE id = ?").run(
        state,
        id.data,
      );
      audit(action, id.data, reason, item.post);
      return c.json({ ok: true, state });
    });
  });

  app.post("/posts/:id/restore", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success) fail(404, "That discussion is unavailable.");
    const { secret, reason } = await adminBody(c, confirmAction);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      const hidden = row<{ sourceCase: string }>(
        db,
        "SELECT source_case AS sourceCase FROM moderation_hidden_posts WHERE post = ?",
        id.data,
      );
      if (!hidden) fail(404, "That discussion is not removed.");
      db.prepare("DELETE FROM moderation_hidden_posts WHERE post = ?").run(
        id.data,
      );
      db.prepare(
        "UPDATE moderation_cases SET state = 'pending' WHERE id = ? AND state = 'removed'",
      ).run(hidden.sourceCase);
      audit("restore-post", hidden.sourceCase, reason, id.data);
      return c.json({ ok: true });
    });
  });

  app.post("/reports/:id/restrict-account", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const id = caseId.safeParse(c.req.param("id"));
    if (!id.success) fail(404, "That report is unavailable.");
    const { secret, reason } = await adminBody(c, confirmAction);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      // Anonymous report targets never resolve to a named moderation identity.
      const target = row<{ id: string; post: string }>(
        db,
        `SELECT u.id, p.id AS post FROM moderation_cases mc
           JOIN posts p ON p.id = mc.post JOIN identities u ON u.id = p.author
           WHERE mc.id = ? AND p.anonymous = 0 AND u.deleted_at IS NULL`,
        id.data,
      );
      if (!target) fail(404, "That account is unavailable for this action.");
      if (isModerationRestricted(db, target.id))
        fail(409, "That account is already restricted.");
      db.prepare(
        "INSERT INTO moderation_restricted_identities(identity_id, restricted_at) VALUES (?, ?)",
      ).run(target.id, now());
      audit("restrict-account", id.data, reason, target.post);
      return c.json({ ok: true });
    });
  });

  app.get("/restricted-accounts", (c) => {
    requireAdmin(c);
    return c.json({
      accounts: rows<{ username: string; restrictedAt: number }>(
        db,
        `SELECT u.username, m.restricted_at AS restrictedAt
         FROM moderation_restricted_identities m JOIN identities u ON u.id = m.identity_id
         WHERE u.deleted_at IS NULL ORDER BY m.restricted_at DESC, u.username LIMIT 100`,
      ),
    });
  });

  app.post("/accounts/:username/reinstate", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const handle = username.safeParse(c.req.param("username"));
    if (!handle.success) fail(404, "That account is unavailable.");
    const { secret, reason } = await adminBody(c, confirmAction);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      const result = db
        .prepare(
          `DELETE FROM moderation_restricted_identities WHERE identity_id IN
         (SELECT id FROM identities WHERE username = ? AND deleted_at IS NULL)`,
        )
        .run(handle.data);
      if (!result.changes) fail(404, "That account is not restricted.");
      audit("reinstate-account", null, reason);
      return c.json({ ok: true });
    });
  });

  app.get("/summary", (c) => {
    requireAdmin(c);
    return transaction(
      db,
      () => {
        const accounts = row<{
          activeAccounts: number;
          restrictedAccounts: number;
        }>(
          db,
          `SELECT COUNT(*) AS activeAccounts,
         (SELECT COUNT(*) FROM moderation_restricted_identities) AS restrictedAccounts
         FROM identities WHERE deleted_at IS NULL`,
        );
        const content = row<{
          postCount: number;
          removedPosts: number;
          pendingReports: number;
        }>(
          db,
          `SELECT (SELECT COUNT(*) FROM posts) AS postCount,
         (SELECT COUNT(*) FROM moderation_hidden_posts) AS removedPosts,
         ((SELECT COUNT(*) FROM moderation_cases WHERE state = 'pending')
           + (SELECT COUNT(*) FROM moderation_subject_reports WHERE state = 'pending')) AS pendingReports`,
        );
        const size =
          row<{ page_size: number }>(db, "PRAGMA page_size")?.page_size ?? 0;
        const pages =
          row<{ page_count: number }>(db, "PRAGMA page_count")?.page_count ?? 0;
        return c.json({
          ...accounts,
          ...content,
          logicalDatabaseBytes: size * pages,
        });
      },
      "read",
    );
  });

  app.get("/controls", (c) => {
    requireAdmin(c);
    return c.json({ registrationPaused: isModerationRegistrationPaused(db) });
  });

  app.put("/controls/registration", async (c) => {
    requireAdmin(c);
    const blocked = credentialLimit(c);
    if (blocked) return blocked;
    const { paused, secret, reason } = await adminBody(c, registration);
    requireSecret(secret);
    return transaction(db, () => {
      requireAdmin(c);
      if (paused !== isModerationRegistrationPaused(db)) {
        if (paused)
          db.prepare(
            "INSERT INTO metadata(key, value) VALUES ('moderation-registration-paused', '1')",
          ).run();
        else
          db.prepare(
            "DELETE FROM metadata WHERE key = 'moderation-registration-paused'",
          ).run();
        audit(
          paused ? "pause-registration" : "resume-registration",
          null,
          reason,
        );
      }
      return c.json({ registrationPaused: paused });
    });
  });
  return app;
}
