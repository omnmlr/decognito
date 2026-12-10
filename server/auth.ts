import {
  argon2,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import * as common from "@zxcvbn-ts/language-common";
import * as english from "@zxcvbn-ts/language-en";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { DatabaseSync } from "node:sqlite";
import type { Account } from "../src/model.ts";
import { row } from "./db.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const sessionLifetime = 30 * day;
const authMemory = 65_536;
const authPasses = 3;
const sessionCap = 12;
const reserved =
  /^(?:admin(?:istrator)?|moderator|mod|decognito|support|staff|root|system|security|abuse|official|help|cog|anonymous|deleted)(?:[0-9_]*)$/;
const commonPasswords = new Set(common.dictionary["passwords-common"]);
const estimator = new ZxcvbnFactory({
  dictionary: { ...common.dictionary, ...english.dictionary },
  graphs: common.adjacencyGraphs,
});

export function passwordIssue(
  username: string,
  password: string,
  breached?: ReadonlySet<string>,
): string | undefined {
  if (!/^[\x20-\x7e\P{C}]+$/u.test(password))
    return "Remove control characters from your password.";
  const chars = Array.from(password);
  if (chars.length < 20) return "Use at least 20 characters.";
  if ((password.match(/\p{Lu}/gu)?.length ?? 0) < 3)
    return "Use at least three uppercase letters.";
  if ((password.match(/\p{Ll}/gu)?.length ?? 0) < 3)
    return "Use at least three lowercase letters.";
  if ((password.match(/[0-9]/g)?.length ?? 0) < 3)
    return "Use at least three digits.";
  if ((password.match(/[\p{P}\p{S}]/gu)?.length ?? 0) < 2)
    return "Use at least two symbols.";
  const simple = (word: string) => word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (simple(password).includes(simple(username)))
    return "Leave your username out of your password.";
  if (
    commonPasswords.has(password.toLowerCase()) ||
    breached?.has(createHash("sha256").update(password).digest("hex"))
  ) {
    return "This password is known or commonly used. Choose a unique password.";
  }
  if (estimator.check(password, [username]).score < 4) {
    return "This password follows a common pattern. Try a unique, randomly generated password.";
  }
}

export function usernameIssue(username: string): string | undefined {
  if (
    reserved.test(username) ||
    !/[a-z]{2}/.test(username) ||
    /__/.test(username)
  ) {
    return "Choose a name with at least two adjacent letters and no repeated underscores. Official names are reserved.";
  }
}

export function derive(password: string, nonce: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      "argon2id",
      {
        message: Buffer.from(password),
        nonce,
        parallelism: 1,
        tagLength: 32,
        memory: authMemory,
        passes: authPasses,
      },
      (error, value) => (error ? reject(error) : resolve(value)),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `argon2id-v19-65536-3-1$${salt.toString("base64url")}$${(await derive(password, salt)).toString("base64url")}`;
}

const dummySalt = randomBytes(16);
const dummyDigest = randomBytes(32);
export async function verifyPassword(
  digest: string | null | undefined,
  password: string,
): Promise<boolean> {
  const [version, salt, hash] = digest?.split("$") ?? [];
  const valid =
    version === "argon2id-v19-65536-3-1" &&
    Boolean(salt && /^[\w-]{22}$/.test(salt)) &&
    Boolean(hash && /^[\w-]{43}$/.test(hash));
  const derived = await derive(
    password,
    valid && salt ? Buffer.from(salt, "base64url") : dummySalt,
  );
  return (
    timingSafeEqual(
      derived,
      valid && hash ? Buffer.from(hash, "base64url") : dummyDigest,
    ) && valid
  );
}

type CredentialState = {
  count: number;
  until: number;
  seen: number;
  busy: boolean;
};
type Budget = { count: number; until: number };

export function admission(now: () => number) {
  const nonce = randomBytes(32);
  const failures = new Map<string, CredentialState>();
  const budgets = new Map<string, Budget>();
  let active = 0;
  let sweepAt = 0;
  const key = (value: string) =>
    createHmac("sha256", nonce).update(value).digest("base64url");

  function sweep() {
    const current = now();
    if (current < sweepAt) return;
    sweepAt = current + minute;
    for (const [id, entry] of failures) {
      if (!entry.busy && current - entry.seen > day) failures.delete(id);
    }
    for (const [id, entry] of budgets)
      if (current >= entry.until) budgets.delete(id);
  }

  function budget(scope: string, id: string, limit: number, window: number) {
    sweep();
    const current = now();
    const name = key(`${scope}:${id}`);
    let entry = budgets.get(name);
    if (!entry || current >= entry.until) {
      if (budgets.size >= 12_000) return 60;
      entry = { count: 0, until: current + window };
      budgets.set(name, entry);
    }
    if (entry.count >= limit)
      return Math.max(1, Math.ceil((entry.until - current) / 1000));
    entry.count++;
    return 0;
  }

  async function work<T>(operation: () => Promise<T>): Promise<T | null> {
    if (active >= 2) return null;
    active++;
    try {
      return await operation();
    } finally {
      active--;
    }
  }

  async function login(
    network: string,
    device: string,
    username: string,
    operation: () => Promise<boolean>,
  ) {
    sweep();
    const current = now();
    const id = key(`login:${network}:${device}:${username}`);
    let entry = failures.get(id);
    if (!entry) {
      if (failures.size >= 12_000) return { wait: 60, ok: false };
      entry = { count: 0, until: 0, seen: current, busy: false };
      failures.set(id, entry);
    }
    if (entry.until > current || entry.busy) {
      return {
        wait: Math.max(1, Math.ceil((entry.until - current) / 1000)),
        ok: false,
      };
    }
    const wait =
      budget("login-network", network, 40, 10 * minute) ||
      budget("login-user-network", `${network}:${username}`, 15, 10 * minute);
    if (wait) return { wait, ok: false };
    entry.busy = true;
    try {
      const ok = await work(operation);
      if (ok === null) return { wait: 2, ok: false };
      if (ok) {
        failures.delete(id);
        return { wait: 0, ok: true };
      }
      entry.count++;
      entry.seen = now();
      if (entry.count === 3) entry.until = entry.seen + 5 * minute;
      if (entry.count >= 5) entry.until = entry.seen + 60 * minute;
      return { wait: 0, ok: false };
    } finally {
      entry.busy = false;
    }
  }

  return { budget, work, login };
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("base64url");
}

export type Viewer = Account & { session: string };

export function sessions(db: DatabaseSync, secure: boolean, now: () => number) {
  const name = secure ? "__Host-decognito" : "decognito";
  const browserName = secure ? "__Host-decognito-browser" : "decognito-browser";
  const options = {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Strict" as const,
  };

  function clear(c: Context) {
    deleteCookie(c, name, options);
  }

  function read(c: Context): Viewer | undefined {
    const token = getCookie(c, name);
    if (!token || !/^[\w-]{43}$/.test(token)) return;
    const result = row<Omit<Viewer, "feedEnabled"> & { feedEnabled: number }>(
      db,
      `
      SELECT u.id, u.username, u.bio, u.feed_enabled AS feedEnabled, s.id AS session
      FROM sessions s JOIN identities u ON u.id = s.identity_id
      WHERE s.digest = ? AND s.expires_at > ? AND u.deleted_at IS NULL
    `,
      digest(token),
      now(),
    );
    if (result) return { ...result, feedEnabled: Boolean(result.feedEnabled) };
  }

  function browser(c: Context): string {
    const current = getCookie(c, browserName);
    if (current && /^[\w-]{43}$/.test(current)) return current;
    const token = randomBytes(32).toString("base64url");
    setCookie(c, browserName, token, { ...options, maxAge: day / 1000 });
    return token;
  }

  function create(identity: string) {
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const current = now();
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(current);
    db.prepare(
      "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE identity_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)",
    ).run(identity, sessionCap - 1);
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)").run(
      digest(token),
      id,
      identity,
      current,
      current + sessionLifetime,
    );
    return token;
  }

  function attach(c: Context, token: string) {
    setCookie(c, name, token, { ...options, maxAge: sessionLifetime / 1000 });
  }

  return { read, create, attach, clear, browser };
}
