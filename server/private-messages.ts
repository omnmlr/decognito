import { Hono, type Context } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { password, username, uuid } from "../src/contracts.ts";
import { type Viewer } from "./auth.ts";
import { row, transaction } from "./db.ts";
import {
  device,
  makePrivateMessageStore,
  type Slot,
} from "./private-message-store.ts";
import {
  createPrivateMatrixRelay,
  object,
  signedDevicePins,
  type PrivateMatrixRelaySettings,
} from "./private-matrix-relay.ts";

export type PrivateMessagesSettings = PrivateMatrixRelaySettings & {
  path: string;
};

type Dependencies = {
  requireViewer: (c: Context) => Viewer;
  verifyCurrent: (
    c: Context,
    viewer: Viewer,
    current: string,
  ) => Promise<{
    wait: number;
    ok: boolean;
    credential?: { password: string | null } | undefined;
  }>;
  currentPassword: (viewer: Viewer) => string | null | undefined;
  limited: (c: Context, seconds: number) => Response;
};

const safeId = z.string().regex(/^[A-Za-z0-9._~+=-]{1,128}$/);
const atom = z.string().regex(/^[A-Za-z0-9\-._+/=]{1,128}$/);
const codeArray = z.array(atom).min(1).max(8);
const controlFields = { transaction_id: safeId };
const sas = {
  request: z.strictObject({
    ...controlFields,
    from_device: safeId,
    methods: codeArray,
    timestamp: z.number().int().safe(),
  }),
  ready: z.strictObject({
    ...controlFields,
    from_device: safeId,
    methods: codeArray,
  }),
  start: z.strictObject({
    ...controlFields,
    from_device: safeId,
    method: z.literal("m.sas.v1"),
    key_agreement_protocols: codeArray,
    hashes: codeArray,
    message_authentication_codes: codeArray,
    short_authentication_string: codeArray,
  }),
  accept: z.strictObject({
    ...controlFields,
    method: z.literal("m.sas.v1").optional(),
    commitment: atom,
    hash: atom,
    key_agreement_protocol: atom,
    message_authentication_code: atom,
    short_authentication_string: codeArray,
  }),
  key: z.strictObject({ ...controlFields, key: atom }),
  mac: z.strictObject({
    ...controlFields,
    keys: atom,
    mac: z.record(z.string().regex(/^ed25519:[A-Za-z0-9+/=_-]{1,128}$/), atom),
  }),
  done: z.strictObject(controlFields),
  cancel: z.strictObject({
    ...controlFields,
    code: atom,
    reason: z.string().max(256),
  }),
};

const heartbeat = 15_000;
const maximumRelayCalls = 16;

// A definitive local refusal cannot create an unresolved provider operation.
// Hold capacity before durable admission and across its exact asynchronous
// dispatch; a dispatch error remains an unknown remote outcome.
export async function runAdmittedPrivateRelay<T, R>(
  reserve: () => (() => void) | undefined,
  admit: () => T | undefined,
  dispatch: (item: T) => Promise<R | undefined>,
): Promise<
  | { state: "busy" | "unavailable" }
  | { state: "dispatched"; result: R | undefined }
> {
  const release = reserve();
  if (!release) return { state: "busy" };
  try {
    const item = admit();
    if (!item) return { state: "unavailable" };
    try {
      return { state: "dispatched", result: await dispatch(item) };
    } catch {
      return { state: "dispatched", result: undefined };
    }
  } finally {
    release();
  }
}

export function createPrivateMessages(
  db: DatabaseSync,
  settings: PrivateMessagesSettings,
  now: () => number,
  dependencies: Dependencies,
) {
  const relay = createPrivateMatrixRelay(settings);
  const store = makePrivateMessageStore(
    db,
    settings.path,
    settings.serverName,
    now,
  );
  const app = new Hono();
  const { requireViewer, verifyCurrent, currentPassword, limited } =
    dependencies;
  const busy = new Map<string, number>();
  let inFlight = 0;
  let sweeping = false;
  let stopped = false;
  const retryAfter = new Map<string, number>();

  function atClock<T>(action: (t: number) => T): T {
    return transaction(db, () => action(store.current()));
  }
  function reserveRelay(owner: string) {
    const current = busy.get(owner) ?? 0;
    if (stopped || inFlight >= maximumRelayCalls || current >= 3) return;
    busy.set(owner, current + 1);
    inFlight++;
    return () => {
      inFlight--;
      const next = (busy.get(owner) ?? 1) - 1;
      if (next) busy.set(owner, next);
      else busy.delete(owner);
    };
  }

  async function bounded<T>(
    s: Slot,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    const result = await runAdmittedPrivateRelay(
      () => reserveRelay(s.owner),
      () => s,
      fn,
    );
    return result.state === "dispatched" ? result.result : undefined;
  }
  async function sweep() {
    if (sweeping || stopped) return;
    sweeping = true;
    try {
      const pending = atClock((t) => store.sweep(t));
      for (const s of pending) {
        const old = retryAfter.get(s.generation) ?? 0;
        if (old > now()) continue;
        retryAfter.set(s.generation, now() + heartbeat);
        if (await bounded(s, () => relay.remove(s))) {
          if (stopped) return;
          atClock(() => store.finishDelete(s));
          retryAfter.delete(s.generation);
        }
      }
      const pendingRooms = atClock((t) => (t ? store.cleanupRooms() : []));
      for (const job of pendingRooms) {
        if (inFlight >= maximumRelayCalls || stopped) break;
        inFlight++;
        try {
          if (
            (await relay.leaveExactRoom(job.roomId, [
              ...new Set([job.first, job.second]),
            ])) &&
            !stopped
          )
            atClock(() => store.finishRoom(job.roomId));
        } catch {
          /* Keep the precise durable cleanup job queued. */
        } finally {
          inFlight--;
        }
      }
    } finally {
      sweeping = false;
    }
  }
  const timer = setInterval(
    () => void sweep().catch(() => undefined),
    heartbeat,
  );
  timer.unref();

  function publicSlot(slot: Slot | undefined) {
    return slot
      ? {
          userId: slot.userId,
          deviceId: slot.deviceId,
          curve25519: slot.state === "active" ? slot.curve25519 : null,
          ed25519: slot.state === "active" ? slot.ed25519 : null,
        }
      : null;
  }
  function unavailable(c: Context) {
    return c.json(
      { error: "That private messaging action is unavailable." },
      409,
    );
  }
  function invalid(c: Context) {
    return c.json(
      { error: "Check the private messaging request and try again." },
      400,
    );
  }
  function transient(c: Context) {
    return c.json(
      { error: "Private messaging is temporarily unavailable." },
      503,
      { "Retry-After": "2" },
    );
  }
  async function payload(c: Context) {
    if (
      c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    )
      return;
    return object(await c.req.json().catch(() => undefined));
  }
  const empty = z.strictObject({});

  app.get("/status", (c) => c.json({ enabled: true }));
  app.get("/device", (c) => {
    const viewer = requireViewer(c);
    return c.json({
      device: atClock((t) => publicSlot(store.mine(viewer, t, true))),
    });
  });
  app.post("/device/enroll", async (c) => {
    const viewer = requireViewer(c);
    const input = z.strictObject({ password }).safeParse(await payload(c));
    if (!input.success) return invalid(c);
    const verified = await verifyCurrent(c, viewer, input.data.password);
    if (verified.wait) return limited(c, verified.wait);
    if (!verified.ok || !verified.credential?.password)
      return c.json({ error: "The current password didn’t match." }, 401);
    const existing = atClock((t) => store.mine(viewer, t, true));
    if (existing) return c.json({ device: publicSlot(existing) });
    if (inFlight >= maximumRelayCalls || (busy.get(viewer.id) ?? 0) >= 3)
      return transient(c);
    const slot = atClock((t) =>
      currentPassword(viewer) === verified.credential?.password
        ? store.reserve(viewer, t)
        : undefined,
    );
    if (!slot) return unavailable(c);
    const bearer = await bounded(slot, async () => {
      if (!slot.registered) {
        await relay.register(slot);
        if (stopped) return;
        if (!atClock((t) => store.didRegister(slot, t))) return;
      }
      return relay.issue(slot);
    });
    if (stopped) return transient(c);
    if (!bearer) {
      atClock(() => store.lostIssue(slot));
      return transient(c);
    }
    const created = atClock((t) => store.settleIssue(slot, bearer, t));
    if (!created) return unavailable(c);
    return c.json({ device: publicSlot(created) }, 201);
  });
  app.post("/device/confirm", async (c) => {
    const viewer = requireViewer(c);
    if (!empty.safeParse(await payload(c)).success) return invalid(c);
    const slot = atClock((t) => store.mine(viewer, t, true));
    if (!slot) return unavailable(c);
    const pins = await bounded(slot, () => relay.pins(slot));
    if (stopped || !pins) return transient(c);
    const confirmed = atClock((t) => store.confirm(slot, pins, t));
    return confirmed
      ? c.json({ device: publicSlot(confirmed) })
      : unavailable(c);
  });
  app.post("/device/revoke", async (c) => {
    const viewer = requireViewer(c);
    if (!empty.safeParse(await payload(c)).success) return invalid(c);
    atClock((t) => {
      const s = store.slot(viewer.id);
      if (s?.session === viewer.session && store.activeSession(s, t))
        store.revoke(s);
    });
    return c.json({ ok: true });
  });
  app.get("/reconciliation", (c) => {
    const viewer = requireViewer(c);
    return c.json({ pending: atClock((t) => store.reconciliation(viewer, t)) });
  });
  app.get("/conversations", (c) => {
    const viewer = requireViewer(c);
    return c.json({
      conversations: atClock((t) =>
        store.readPairs(viewer, t).flatMap(({ p, other }) => {
          const person = row<{ username: string }>(
            db,
            "SELECT username FROM identities WHERE id=? AND deleted_at IS NULL",
            other.owner,
          );
          if (!person) return [];
          return [
            {
              id: p.id,
              peer: person,
              direction: p.a === viewer.id ? "outgoing" : "incoming",
              state: p.state === "active" ? "accepted" : "pending",
              roomId: p.state === "active" ? p.roomId : null,
              peerDevice: device(other) ?? null,
              expiresAt: p.expiresAt,
            },
          ];
        }),
      ),
    });
  });
  app.post("/requests", async (c) => {
    const viewer = requireViewer(c);
    const data = z.strictObject({ username }).safeParse(await payload(c));
    if (!data.success) return invalid(c);
    const id = atClock((t) => store.request(viewer, data.data.username, t));
    return id ? c.json({ id }, 201) : unavailable(c);
  });
  app.post("/requests/:id/accept", async (c) => {
    const viewer = requireViewer(c);
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success || !empty.safeParse(await payload(c)).success)
      return invalid(c);
    const operation = await runAdmittedPrivateRelay(
      () => reserveRelay(viewer.id),
      () => atClock((t) => store.admitAccept(viewer, id.data, t)),
      (item) =>
        relay.pairRoom(
          item.other,
          item.own,
          (newId) =>
            !stopped &&
            atClock(() => store.noteRoom(id.data, newId, item.other, item.own)),
          (newId) =>
            !stopped &&
            atClock((t) =>
              store.beginRoomInvite(
                viewer,
                id.data,
                newId,
                item.other,
                item.own,
                t,
              ),
            ),
          (newId) =>
            !stopped &&
            atClock((t) =>
              store.canJoinRoom(
                viewer,
                id.data,
                newId,
                item.other,
                item.own,
                t,
              ),
            ),
        ),
    );
    if (stopped || operation.state === "busy") return transient(c);
    if (operation.state !== "dispatched") return unavailable(c);
    const roomId = operation.result;
    if (!roomId) {
      if (atClock(() => store.cancelAccept(id.data))) {
        return c.json(
          {
            error:
              "The relay did not confirm room creation. This request is paused for reconciliation.",
          },
          503,
        );
      }
      return transient(c);
    }
    if (atClock((t) => store.settleAccept(viewer, id.data, roomId, t)))
      return c.json({ ok: true });
    atClock(() => store.cancelAccept(id.data));
    return unavailable(c);
  });
  app.post("/requests/:id/withdraw", async (c) => {
    const viewer = requireViewer(c);
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success || !empty.safeParse(await payload(c)).success)
      return invalid(c);
    return atClock((t) => store.withdraw(viewer, id.data, t))
      ? c.json({ ok: true })
      : unavailable(c);
  });
  app.post("/conversations/:id/messages", async (c) => {
    const viewer = requireViewer(c);
    const id = uuid.safeParse(c.req.param("id"));
    const data = z
      .strictObject({ id: uuid, envelope: z.unknown() })
      .safeParse(await payload(c));
    if (!id.success || !data.success) return invalid(c);
    const sent = atClock((t) =>
      store.send(viewer, id.data, data.data.id, data.data.envelope, t),
    );
    return sent
      ? c.json(
          { queued: true, id: data.data.id, expiresAt: sent.expiresAt },
          202,
        )
      : unavailable(c);
  });
  app.get("/mailbox", (c) => {
    const viewer = requireViewer(c);
    return c.json({ entries: atClock((t) => store.mailbox(viewer, t)) });
  });
  app.post("/mailbox/ack", async (c) => {
    const viewer = requireViewer(c);
    const data = z
      .strictObject({ ids: z.array(uuid).min(1).max(8) })
      .safeParse(await payload(c));
    if (!data.success) return invalid(c);
    atClock((t) => store.acknowledge(viewer, data.data.ids, t));
    return c.json({ ok: true });
  });

  const matrixPrefix = "/_matrix/client";
  const roomFilter = {
    room: { timeline: { limit: 1 }, state: { lazy_load_members: false } },
    presence: { types: [] },
  };
  const matrixHttp = (c: Context, http: number) => {
    const status =
      http === 429
        ? 429
        : http === 401
          ? 401
          : http === 400
            ? 400
            : http === 403
              ? 403
              : http === 404
                ? 404
                : 503;
    return c.json(
      {
        errcode:
          status === 429
            ? "M_LIMIT_EXCEEDED"
            : status === 401
              ? "M_UNKNOWN_TOKEN"
              : status === 403
                ? "M_FORBIDDEN"
                : "M_UNKNOWN",
        error: "Private Matrix request unavailable.",
        ...(status === 429 ? { retry_after_ms: 2000 } : {}),
      },
      status,
    );
  };
  app.all("/matrix/*", async (c) => {
    const viewer = requireViewer(c);
    const initial = atClock((t) => {
      const own = store.mine(viewer, t, true);
      return own
        ? {
            own,
            pairs: store.readPairs(viewer, t),
          }
        : undefined;
    });
    if (!initial?.own.bearer) return matrixHttp(c, 401);
    const { own } = initial;
    const pairs = initial.pairs.filter((p) => p.p.state === "active");
    const matrixRoot = "/api/v1/private/messages/matrix";
    const url = new URL(c.req.url);
    const path = url.pathname.slice(matrixRoot.length);
    const cmd = path.startsWith(matrixPrefix + "/")
      ? path.slice(matrixPrefix.length)
      : "";
    const method = c.req.method;
    const knownUsers = new Map(
      [own, ...pairs.map((p) => p.other)].map((s) => [s.userId, s.deviceId]),
    );
    let target = matrixPrefix + cmd;
    let input: object | undefined;
    let kind: "sync" | "plain" | "key-query" | "key-claim" = "plain";
    const keyTargets = new Map<string, string>();
    if (
      method === "GET" &&
      [
        "/versions",
        "/v3/pushrules/",
        "/v3/pushrules",
        "/v3/capabilities",
      ].includes(cmd)
    ) {
      if (url.search) return matrixHttp(c, 400);
    } else if (
      method === "GET" &&
      cmd === "/v3/room_keys/version" &&
      !url.search
    ) {
      // Explicitly no backup/version: the application has no content or keys
      // to store upstream. Rust uses the standard error to keep local crypto.
      return c.json(
        { errcode: "M_NOT_FOUND", error: "No private key backup." },
        404,
      );
    } else if (method === "GET" && cmd === "/v3/sync") {
      // Try the original cursor again after the exact tracking-room authority
      // settles. A successful cursor must not skip membership we withheld.
      if (initial.pairs.some((p) => p.p.state === "joining"))
        return matrixHttp(c, 503);
      const allowed = new URLSearchParams();
      const limits = {
        since: 1400,
        filter: 2048,
        timeout: 6,
        set_presence: 7,
        full_state: 5,
        "org.matrix.msc4222.use_state_after": 5,
      } as const;
      for (const [key, value] of url.searchParams) {
        // The pinned SDK sends an initial cache-buster, not a Matrix parameter.
        // The endpoint already uses no-store and needn't forward it.
        if (key === "_cacheBuster" && /^[0-9]{1,16}$/.test(value)) continue;
        const ceiling = limits[key as keyof typeof limits];
        if (
          !Object.hasOwn(limits, key) ||
          allowed.has(key) ||
          !ceiling ||
          value.length > ceiling
        )
          return matrixHttp(c, 400);
        allowed.set(key, value);
      }
      const millis = allowed.get("timeout") ?? "0",
        filter = allowed.get("filter");
      if (
        !/^\d+$/.test(millis) ||
        (allowed.get("set_presence") !== null &&
          allowed.get("set_presence") !== "offline")
      )
        return matrixHttp(c, 400);
      if (filter !== null && !/^\d+$/.test(filter)) {
        try {
          if (!object(JSON.parse(filter))) return matrixHttp(c, 400);
        } catch {
          return matrixHttp(c, 400);
        }
        // The stock SDK starts with a legitimate inline filter before loading
        // its persisted ID. Apply the same bounded filter for either startup.
        allowed.set("filter", JSON.stringify(roomFilter));
      }
      allowed.set("timeout", String(Math.min(Number(millis), 8500)));
      allowed.set("set_presence", "offline");
      target += "?" + allowed.toString();
      kind = "sync";
    } else if (
      method === "POST" &&
      ["/v3/keys/query", "/v3/keys/claim", "/v3/keys/upload"].includes(cmd)
    ) {
      if (url.search) return matrixHttp(c, 400);
      const raw = await payload(c);
      if (!raw) return matrixHttp(c, 400);
      if (cmd.endsWith("/upload")) {
        if (
          Object.keys(raw).some(
            (k) =>
              !["device_keys", "one_time_keys", "fallback_keys"].includes(k),
          )
        )
          return matrixHttp(c, 400);
        if (raw.device_keys !== undefined) {
          const pins = signedDevicePins(raw.device_keys, own);
          if (!pins || !atClock((t) => store.reservePins(own, pins, t)))
            return matrixHttp(c, 403);
        }
        input = raw;
      } else {
        const claim = cmd.endsWith("/claim");
        const match = object(raw[claim ? "one_time_keys" : "device_keys"]);
        if (!match || Object.keys(match).length > knownUsers.size)
          return matrixHttp(c, 403);
        const map = Object.create(null) as Record<string, unknown>;
        for (const [some, keys] of Object.entries(match)) {
          const exact = knownUsers.get(some);
          if (!exact) return matrixHttp(c, 403);
          keyTargets.set(some, exact);
          if (claim) {
            const fields = object(keys);
            if (
              !fields ||
              Object.keys(fields).length !== 1 ||
              fields[exact] !== "signed_curve25519"
            )
              return matrixHttp(c, 403);
            map[some] = { [exact]: "signed_curve25519" };
          } else {
            if (
              !Array.isArray(keys) ||
              keys.length > 1 ||
              (keys.length === 1 && keys[0] !== exact)
            )
              return matrixHttp(c, 403);
            map[some] = [exact];
          }
        }
        input = {
          [claim ? "one_time_keys" : "device_keys"]: map,
          timeout: 3500,
        };
        kind = claim ? "key-claim" : "key-query";
      }
    } else if (cmd.startsWith("/v3/user/")) {
      const match = /^\/v3\/user\/([^/]+)\/filter(?:\/(\d{1,40}))?$/.exec(cmd);
      if (
        !match ||
        decodeURIComponent(match[1] ?? "") !== own.userId ||
        url.search
      )
        return matrixHttp(c, 403);
      target =
        matrixPrefix + "/v3/user/" + encodeURIComponent(own.userId) + "/filter";
      if (method === "POST" && !match[2]) {
        // Private two-user tracking rooms have only security/membership state.
        // Don't permit arbitrary rooms or filters with unbounded timelines.
        await payload(c);
        input = roomFilter;
      } else if (method === "GET" && match[2]) target += "/" + match[2];
      else return matrixHttp(c, 403);
    } else if (method === "PUT" && cmd.startsWith("/v3/sendToDevice/")) {
      const match =
        /^\/v3\/sendToDevice\/m\.key\.verification\.([a-z]+)\/([^/]+)$/.exec(
          cmd,
        );
      if (
        !match ||
        !match[1] ||
        !Object.hasOwn(sas, match[1]) ||
        url.search ||
        !match[2] ||
        !safeId.safeParse(decodeURIComponent(match[2])).success
      )
        return matrixHttp(c, 403);
      const step = match[1] as keyof typeof sas;
      const data = object((await payload(c))?.messages);
      if (!data || Object.keys(data).length !== 1) return matrixHttp(c, 403);
      const destination = Object.keys(data)[0]!;
      const devices = object(data[destination]);
      const targetPair = pairs.find(
        (item) => item.other.userId === destination,
      );
      if (!targetPair || !devices || Object.keys(devices).length !== 1)
        return matrixHttp(c, 403);
      const structure = sas[step].safeParse(devices[targetPair.other.deviceId]);
      if (!structure.success) return matrixHttp(c, 400);
      const control = structure.data;
      if ("from_device" in control && control.from_device !== own.deviceId)
        return matrixHttp(c, 403);
      if ("mac" in control) {
        const mac = object(control.mac);
        if (
          !mac ||
          Object.keys(mac).length !== 1 ||
          !Object.hasOwn(mac, "ed25519:" + own.deviceId)
        )
          return matrixHttp(c, 403);
      }
      if ("reason" in control) control.reason = "Verification was canceled.";
      const receipt = atClock((t) => {
        const item = store.onePair(viewer, targetPair.p.id, t);
        return (
          item &&
          store.sendControl(
            item,
            decodeURIComponent(match[2]!),
            "m.key.verification." + step,
            control,
            t,
          )
        );
      });
      return receipt ? c.json({}) : matrixHttp(c, 403);
    } else return matrixHttp(c, 404);

    // Parsing awaited JSON. Re-check exact live session and device before
    // using any delegated Matrix operation.
    const current = atClock((t) => {
      const live = store.mine(viewer, t, true);
      if (live?.generation !== own.generation || live?.bearer !== own.bearer)
        return false;
      const still = new Map(
        [
          live,
          ...store
            .readPairs(viewer, t)
            .filter((item) => item.p.state === "active")
            .map((item) => item.other),
        ].map((s) => [s.userId, s.deviceId]),
      );
      return Array.from(keyTargets).every(
        ([user, targetDevice]) => still.get(user) === targetDevice,
      );
    });
    if (!current) return matrixHttp(c, 401);
    const result = await bounded(own, () =>
      relay.relay(
        method,
        target,
        own.bearer,
        input,
        kind === "sync" ? 10500 : 4200,
      ),
    );
    if (stopped || !result) return matrixHttp(c, 503);
    if (result.status !== 200) return matrixHttp(c, result.status);
    const refreshed = atClock((t) => {
      const owner = store.mine(viewer, t, true);
      return owner?.generation === own.generation
        ? store.readPairs(viewer, t)
        : undefined;
    });
    if (!refreshed) return matrixHttp(c, 401);
    if (kind === "sync" && refreshed.some((p) => p.p.state === "joining"))
      return matrixHttp(c, 503);
    const post = refreshed.filter((p) => p.p.state === "active");
    const json = result.json;
    if (kind === "sync") {
      const rooms = new Set(post.map((x) => x.p.roomId));
      // Only this exact user's still-accepted metadata-only tracking rooms
      // and currently approved device signals can reach the stock browser SDK.
      const outputRooms = object(json.rooms);
      const joined = Object.entries(object(outputRooms?.join) ?? {}).filter(
        ([id]) => rooms.has(id),
      );
      json.rooms = { join: Object.fromEntries(joined) };
      const allowedUsers = new Set([
        own.userId,
        ...post.map((x) => x.other.userId),
      ]);
      const lists = object(json.device_lists);
      if (lists)
        json.device_lists = Object.fromEntries(
          ["changed", "left"].map((key) => [
            key,
            Array.isArray(lists[key])
              ? lists[key].filter(
                  (value: unknown) =>
                    typeof value === "string" && allowedUsers.has(value),
                )
              : [],
          ]),
        );
      // Application ciphertext and SAS controls have their own bounded mailbox.
      json.to_device = { events: [] };
    }
    if (kind === "key-query" || kind === "key-claim") {
      const allowed = new Map(
        [own, ...post.map((p) => p.other)].map((s) => [s.userId, s.deviceId]),
      );
      const field = kind === "key-query" ? "device_keys" : "one_time_keys";
      const devices = object(json[field]) ?? {};
      json[field] = Object.fromEntries(
        Object.entries(devices)
          .filter(([id]) => allowed.has(id))
          .map(([id, raw]) => [
            id,
            Object.fromEntries(
              Object.entries(object(raw) ?? {}).filter(
                ([dev]) => allowed.get(id) === dev,
              ),
            ),
          ]),
      );
      for (const key of [
        "master_keys",
        "self_signing_keys",
        "user_signing_keys",
      ] as const)
        delete json[key];
    }
    return c.json(json);
  });

  const wake = () => void sweep().catch(() => undefined);
  return {
    app,
    invalidatePair: store.invalidatePair,
    sweep: wake,
    close: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
