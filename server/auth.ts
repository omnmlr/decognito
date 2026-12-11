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
  if (/[\p{Cc}\p{Cs}]/u.test(password))
    return "Remove control characters from your password.";
  const chars = Array.from(password);
  if (chars.length < 20) return "Use at least 20 characters.";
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
  const [version, salt, hash, extra] = digest?.split("$") ?? [];
  const valid =
    extra === undefined &&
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
type BudgetRule = [scope: string, id: string, limit: number, window: number];
const bucketCap = 12_000;
const hashSlots = 2;

export function admission(now: () => number) {
  const nonce = randomBytes(32);
  const failures = new Map<string, CredentialState>();
  const budgets = new Map<string, Budget>();
  let active = 0;
  let sweepAt = 0;
  const key = (value: string) =>
    createHmac("sha256", nonce).update(value).digest("base64url");

  function sweep(current: number) {
    if (current < sweepAt) return;
    sweepAt = current + minute;
    for (const [id, entry] of failures) {
      if (!entry.busy && current - entry.seen > day) failures.delete(id);
    }
    for (const [id, entry] of budgets)
      if (current >= entry.until) budgets.delete(id);
  }

  // Internal rules have distinct scopes. Stage the debits: a narrower refusal
  // must not use another person's share of the broader network allowance.
  function takeBudgets(current: number, rules: BudgetRule[]): number {
    const pending: [string, Budget][] = [];
    let newKeys = 0;
    for (const [scope, id, limit, window] of rules) {
      const name = key(`${scope}:${id}`);
      const old = budgets.get(name);
      const entry =
        old && current < old.until
          ? old
          : { count: 0, until: current + window };
      if (entry.count >= limit)
        return Math.max(1, Math.ceil((entry.until - current) / 1000));
      if (!old) newKeys++;
      if (budgets.size + newKeys > bucketCap) return 60;
      pending.push([name, entry]);
    }
    for (const [name, entry] of pending) {
      entry.count++;
      budgets.set(name, entry);
    }
    return 0;
  }

  function budget(...rule: BudgetRule) {
    const current = now();
    sweep(current);
    return takeBudgets(current, [rule]);
  }

  async function work<T>(operation: () => Promise<T>): Promise<T | null> {
    if (active >= hashSlots) return null;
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
    const current = now();
    sweep(current);
    const id = key(`login:${network}:${device}:${username}`);
    let entry = failures.get(id);
    if (entry && (entry.until > current || entry.busy)) {
      return {
        wait: Math.max(1, Math.ceil((entry.until - current) / 1000)),
        ok: false,
      };
    }
    // No work queue. A capacity refusal starts no password check and should
    // not spend login-work allowance. The per-request HTTP budget is separate.
    if (active >= hashSlots) return { wait: 2, ok: false };
    if (!entry && failures.size >= bucketCap) return { wait: 60, ok: false };
    const wait = takeBudgets(current, [
      ["login-network", network, 40, 10 * minute],
      ["login-user-network", `${network}:${username}`, 15, 10 * minute],
    ]);
    if (wait) return { wait, ok: false };
    if (!entry) {
      entry = { count: 0, until: 0, seen: current, busy: false };
      failures.set(id, entry);
    }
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
