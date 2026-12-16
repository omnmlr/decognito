// Lazy-load this module only after the private-messaging capability is enabled.
import {
  ClientEvent,
  createClient,
  SyncState,
  type MatrixClient,
} from "matrix-js-sdk";
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  VerifierEvent,
  type ShowSasCallbacks,
  type VerificationRequest,
  type Verifier,
} from "matrix-js-sdk/lib/crypto-api/index.js";
import type { ToDeviceBatch } from "matrix-js-sdk/lib/models/ToDeviceMessage.js";
import type { ReceivedToDeviceMessage } from "matrix-js-sdk/lib/sync-accumulator.js";
import type { Logger } from "matrix-js-sdk/lib/logger.js";

const API = "/api/v1/private/messages";
const MATRIX = API + "/matrix";
const MESSAGE = "org.decognito.private.message";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY = /^[A-Za-z0-9+/]{43}$/;
const SAS = "m.sas.v1";
const controls = new Set([
  "m.key.verification.request",
  "m.key.verification.ready",
  "m.key.verification.start",
  "m.key.verification.accept",
  "m.key.verification.key",
  "m.key.verification.mac",
  "m.key.verification.done",
  "m.key.verification.cancel",
]);

export type MatrixDevice = {
  userId: string;
  deviceId: string;
  curve25519: string;
  ed25519: string;
};
type Identity = Pick<MatrixDevice, "userId" | "deviceId">;
export type PrivatePeer = {
  conversationId: string;
  roomId: string;
  peer: MatrixDevice;
};
export type PrivateIncoming = {
  id: string;
  conversationId: string;
  text: string;
  receivedAt: number;
  peer: MatrixDevice;
};
export type PrivateVerificationRequest = {
  conversationId: string;
  peer: MatrixDevice;
  accept(): Promise<void>;
  reject(): Promise<void>;
};
export type PrivateSas = {
  conversationId: string;
  peer: MatrixDevice;
  decimal: readonly number[];
  emoji: readonly (readonly [string, string])[];
  confirm(): Promise<void>;
  reject(): Promise<void>;
};
export type PrivateCryptoCallbacks = {
  // Resolve only after durable local history commit. Rejection must never ACK.
  onIncoming?(message: PrivateIncoming): Promise<void>;
  onVerificationRequest?(request: PrivateVerificationRequest): void;
  onSas?(sas: PrivateSas): void;
  onTrustChanged?(conversationId: string): void;
  onSync?(): void;
  onUnavailable?(): void;
};
export interface PrivateCrypto {
  readonly keys: MatrixDevice;
  setPeers(peers: readonly PrivatePeer[]): void;
  isVerified(peer: MatrixDevice): Promise<boolean>;
  verifyPeer(peer: MatrixDevice): Promise<void>;
  sendText(
    conversationId: string,
    peer: MatrixDevice,
    text: string,
    id?: string,
  ): Promise<string>;
  stop(): void;
}

type Json = Record<string, unknown>;
type EventShape = { sender: string; type: string; content: Json };
type Entry = {
  id: string;
  conversationId: string;
  messageId?: string;
  event: EventShape;
};
function object(v: unknown): v is Json {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function wireEvent(v: unknown): v is EventShape {
  return (
    object(v) &&
    typeof v.sender === "string" &&
    typeof v.type === "string" &&
    object(v.content)
  );
}
function parseEntry(v: unknown): Entry | undefined {
  if (
    !object(v) ||
    typeof v.id !== "string" ||
    !UUID.test(v.id) ||
    typeof v.conversationId !== "string" ||
    !wireEvent(v.event)
  )
    return undefined;
  if (v.event.type === "m.room.encrypted") {
    if (typeof v.messageId !== "string" || !UUID.test(v.messageId))
      return undefined;
    return {
      id: v.id,
      messageId: v.messageId,
      conversationId: v.conversationId,
      event: v.event,
    };
  }
  if (!controls.has(v.event.type) || v.messageId !== undefined)
    return undefined;
  return { id: v.id, conversationId: v.conversationId, event: v.event };
}
function sameDevice(left: MatrixDevice, right: MatrixDevice): boolean {
  return (
    left.userId === right.userId &&
    left.deviceId === right.deviceId &&
    left.curve25519 === right.curve25519 &&
    left.ed25519 === right.ed25519
  );
}
function sameControl(left: EventShape, right: EventShape): boolean {
  if (left.sender !== right.sender || left.type !== right.type) return false;
  return canonical(left.content) === canonical(right.content);
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (object(v))
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(v[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(v) ?? "";
}
function validText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    new TextEncoder().encode(value).length <= 3_000
  );
}

// Do not let the SDK emit user IDs, payloads, or session metadata to devtools.
const silent = () => undefined;
const logger: Logger = {
  trace: silent,
  debug: silent,
  info: silent,
  warn: silent,
  error: silent,
  getChild: () => logger,
};
function privateError(): Error {
  return new Error("Encrypted messaging is unavailable. Try again.");
}

export async function startPrivateCrypto(
  identity: Identity,
  callbacks: PrivateCryptoCallbacks,
  externalSignal?: AbortSignal,
): Promise<PrivateCrypto> {
  if (
    !globalThis.isSecureContext ||
    !globalThis.indexedDB ||
    !navigator.locks ||
    externalSignal?.aborted
  ) {
    throw privateError();
  }

  // The SDK's persistent IndexedDB store lives only in this origin/browser profile.
  // This is not protection against scripts on the same origin or device compromise.
  // One tab owns each store to avoid concurrent Rust session and ratchet writes.
  const store =
    "decognito-private-v1:" +
    JSON.stringify([identity.userId, identity.deviceId]);
  const scope = new AbortController();
  const abort = () => scope.abort();
  externalSignal?.addEventListener("abort", abort, { once: true });
  if (externalSignal?.aborted) abort();

  let unlock: () => void = silent;
  const hold = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const locked = await new Promise<boolean>((resolve) => {
    void navigator.locks
      .request(store, { ifAvailable: true }, async (lock) => {
        resolve(Boolean(lock) && !scope.signal.aborted);
        if (lock && !scope.signal.aborted) await hold;
      })
      .catch(() => resolve(false));
  });
  if (!locked) {
    externalSignal?.removeEventListener("abort", abort);
    throw new Error(
      "Private messaging is already open in another tab or is unavailable.",
    );
  }

  const alive = () => !scope.signal.aborted;
  let client: MatrixClient | undefined;
  let initializing = true;
  let peers = new Map<string, PrivatePeer>();
  let offered: Entry[] = [];
  const processed = new Set<string>();
  const processing = new Set<string>();
  const awaitingHistory = new Map<
    string,
    { pair: PrivatePeer; message: PrivateIncoming }
  >();
  const requests = new WeakSet<VerificationRequest>();
  const active = new Map<string, VerificationRequest | symbol>();
  const sending = new Map<
    string,
    {
      conversationId: string;
      peer: MatrixDevice;
      text: string;
      batch: ToDeviceBatch;
    }
  >();
  let sendBusy = false;
  scope.signal.addEventListener(
    "abort",
    () => {
      externalSignal?.removeEventListener("abort", abort);
      client?.stopClient();
      peers.clear();
      offered = [];
      processed.clear();
      processing.clear();
      awaitingHistory.clear();
      active.clear();
      sending.clear();
      if (!initializing) unlock();
    },
    { once: true },
  );

  async function app(path: string, data?: Json): Promise<unknown> {
    const response = await fetch(API + path, {
      method: data ? "POST" : "GET",
      ...(data
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }
        : {}),
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]),
    });
    if (!response.ok) throw privateError();
    return response.json();
  }
  function pairFor(peer: MatrixDevice): PrivatePeer | undefined {
    return [...peers.values()].find((item) => sameDevice(item.peer, peer));
  }
  function bound(pair: PrivatePeer): boolean {
    if (!alive() || peers.get(pair.conversationId) !== pair) return false;
    const room = client?.getRoom(pair.roomId);
    if (
      !room ||
      room.getMyMembership() !== "join" ||
      !room.hasEncryptionStateEvent()
    )
      return false;
    const joined = room.getJoinedMembers();
    return (
      joined.length === 2 &&
      joined.some((member) => member.userId === identity.userId) &&
      joined.some((member) => member.userId === pair.peer.userId)
    );
  }
  async function pinState(pair: PrivatePeer) {
    const crypto = client?.getCrypto();
    if (!crypto || !bound(pair)) return "pending";
    const map = await crypto.getUserDeviceInfo([pair.peer.userId], false);
    const device = map.get(pair.peer.userId)?.get(pair.peer.deviceId);
    if (!device || !bound(pair)) return "pending";
    return device.getIdentityKey() === pair.peer.curve25519 &&
      device.getFingerprint() === pair.peer.ed25519
      ? "matched"
      : "mismatch";
  }
  async function pinsMatch(pair: PrivatePeer): Promise<boolean> {
    return (await pinState(pair)) === "matched";
  }

  function waitForVerificationPeer(
    sdk: MatrixClient,
    pair: PrivatePeer,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let checking = false;
      let changedWhileChecking = false;
      function finish(ok: boolean) {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        scope.signal.removeEventListener("abort", stopWaiting);
        sdk.off(ClientEvent.Sync, check);
        sdk.off(CryptoEvent.DevicesUpdated, deviceUpdate);
        if (ok) resolve();
        else reject(privateError());
      }
      function stopWaiting() {
        finish(false);
      }
      function deviceUpdate(users: string[]) {
        if (users.includes(pair.peer.userId)) check();
      }
      function check() {
        if (settled) return;
        if (!alive() || peers.get(pair.conversationId) !== pair) {
          finish(false);
          return;
        }
        if (checking) {
          changedWhileChecking = true;
          return;
        }
        checking = true;
        void pinState(pair)
          .then((state) => {
            if (state === "matched") finish(true);
            else if (state === "mismatch") finish(false);
          }, stopWaiting)
          .finally(() => {
            checking = false;
            if (changedWhileChecking) {
              changedWhileChecking = false;
              check();
            }
          });
      }
      const deadline = setTimeout(stopWaiting, 12_000);
      scope.signal.addEventListener("abort", stopWaiting, { once: true });
      sdk.on(ClientEvent.Sync, check);
      sdk.on(CryptoEvent.DevicesUpdated, deviceUpdate);
      check();
    });
  }
  async function verified(pair: PrivatePeer): Promise<boolean> {
    if (!(await pinsMatch(pair))) return false;
    const trust = await client
      ?.getCrypto()
      ?.getDeviceVerificationStatus(pair.peer.userId, pair.peer.deviceId);
    return Boolean(bound(pair) && trust?.localVerified && !trust.blocked);
  }

  let authFilterId: string | undefined;
  let ackBusy = false;
  async function flushAck() {
    if (ackBusy || !alive() || processed.size === 0) return;
    const ids = [...processed].slice(0, 8);
    ackBusy = true;
    try {
      await app("/mailbox/ack", { ids });
      for (const id of ids) processed.delete(id);
      offered = offered.filter((entry) => !ids.includes(entry.id));
    } catch {
      // Retry on a later genuine sync. Do not expose provider details to the UI.
    } finally {
      ackBusy = false;
    }
  }

  async function matrixFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (
      url.origin !== location.origin ||
      !url.pathname.startsWith(MATRIX + "/_matrix/client/")
    ) {
      throw privateError();
    }
    // The SDK needs a marker access token to use its authenticated methods. It
    // is never a credential and neither the marker nor any Authorization header
    // is transmitted. The same-origin relay binds the normal app session.
    url.searchParams.delete("access_token");
    const headers = new Headers(request.headers);
    headers.delete("Authorization");
    const filterPath =
      MATRIX +
      "/_matrix/client/v3/user/" +
      encodeURIComponent(identity.userId) +
      "/filter";
    const syncPath = MATRIX + "/_matrix/client/v3/sync";
    const requestedFilter = url.searchParams.get("filter");
    if (
      url.pathname === syncPath &&
      requestedFilter !== null &&
      !/^\d+$/.test(requestedFilter)
    ) {
      // The SDK creates a filter, then uses inline JSON only on first sync.
      // The narrow relay permits only the server-created own-filter ID.
      if (!authFilterId || !requestedFilter.startsWith("{"))
        throw privateError();
      url.searchParams.set("filter", authFilterId);
    }
    const read = request.method === "GET" || request.method === "HEAD";
    const response = await fetch(url, {
      method: request.method,
      headers,
      ...(!read ? { body: await request.arrayBuffer() } : {}),
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([scope.signal, request.signal]),
    });
    if (
      response.ok &&
      request.method === "POST" &&
      url.pathname === filterPath
    ) {
      const filter: unknown = await response.clone().json();
      if (
        object(filter) &&
        typeof filter.filter_id === "string" &&
        /^\d{1,40}$/.test(filter.filter_id)
      ) {
        authFilterId = filter.filter_id;
      }
    }
    if (!response.ok || url.pathname !== syncPath || !alive() || !peers.size)
      return response;
    void flushAck();
    try {
      const raw: unknown = await app("/mailbox");
      if (
        !object(raw) ||
        !Array.isArray(raw.entries) ||
        raw.entries.length > 128
      )
        return response;
      const entries: Entry[] = [];
      const eligible = new Set<string>();
      for (const candidate of raw.entries) {
        const entry = parseEntry(candidate);
        if (!entry) continue;
        eligible.add(entry.id);
        if (processed.has(entry.id) || processing.has(entry.id)) continue;
        const pending = awaitingHistory.get(entry.id);
        if (pending) {
          void commitHistory(entry.id, pending.pair, pending.message);
          continue;
        }
        const pair = peers.get(entry.conversationId);
        if (!pair || entry.event.sender !== pair.peer.userId || !bound(pair))
          continue;
        if (entry.messageId && !(await verified(pair))) continue;
        entries.push(entry);
      }
      for (const id of awaitingHistory.keys()) {
        if (!eligible.has(id)) awaitingHistory.delete(id);
      }
      if (!entries.length || !alive()) {
        offered = [];
        return response;
      }
      const sync: unknown = await response.clone().json();
      if (!object(sync) || typeof sync.next_batch !== "string") return response;
      if (
        sync.to_device !== undefined &&
        (!object(sync.to_device) || !Array.isArray(sync.to_device.events))
      )
        return response;
      const existing =
        object(sync.to_device) && Array.isArray(sync.to_device.events)
          ? sync.to_device.events
          : [];
      offered = entries;
      // Preserve the actual homeserver cursor, keys and other sync fields.
      return Response.json({
        ...sync,
        to_device: {
          events: [...existing, ...entries.map((entry) => entry.event)],
        },
      });
    } catch {
      return response;
    }
  }

  async function commitHistory(
    id: string,
    pair: PrivatePeer,
    message: PrivateIncoming,
  ) {
    if (!callbacks.onIncoming || processing.has(id)) return;
    processing.add(id);
    try {
      if (!(await verified(pair)) || !bound(pair)) {
        awaitingHistory.delete(id);
        return;
      }
      await callbacks.onIncoming(message);
      awaitingHistory.delete(id);
      if (!alive()) return;
      processed.add(id);
      void flushAck();
    } catch {
      // Keep a bounded, in-memory retry of the already-ratcheted clear event.
      // A browser crash between SDK decryption and durable history can still
      // lose this message; never treat a successful sync as a delivery receipt.
    } finally {
      processing.delete(id);
    }
  }

  async function receive(value: ReceivedToDeviceMessage) {
    if (!alive() || !wireEvent(value.message)) return;
    const { message, encryptionInfo } = value;
    if (!encryptionInfo && controls.has(message.type)) {
      const entry = offered.find(
        (item) => !item.messageId && sameControl(item.event, message),
      );
      if (entry) {
        processed.add(entry.id);
        void flushAck();
      }
      return;
    }
    if (message.type !== MESSAGE || !encryptionInfo || !callbacks.onIncoming)
      return;
    const { id, conversationId, text } = message.content;
    if (
      typeof id !== "string" ||
      !UUID.test(id) ||
      typeof conversationId !== "string" ||
      !validText(text)
    )
      return;
    const pair = peers.get(conversationId);
    const entry = offered.find(
      (item) => item.messageId === id && item.conversationId === conversationId,
    );
    if (
      !pair ||
      !entry ||
      processed.has(entry.id) ||
      processing.has(entry.id) ||
      message.sender !== pair.peer.userId ||
      encryptionInfo.sender !== pair.peer.userId ||
      encryptionInfo.senderDevice !== pair.peer.deviceId ||
      encryptionInfo.senderCurve25519KeyBase64 !== pair.peer.curve25519
    )
      return;
    if (!awaitingHistory.has(entry.id) && awaitingHistory.size >= 128) return;
    const incoming = {
      id,
      conversationId,
      text,
      receivedAt: Date.now(),
      peer: { ...pair.peer },
    };
    awaitingHistory.set(entry.id, { pair, message: incoming });
    await commitHistory(entry.id, pair, incoming);
  }

  function watchVerification(request: VerificationRequest, pair: PrivatePeer) {
    if (requests.has(request)) return;
    requests.add(request);
    active.set(pair.conversationId, request);
    let verifier: Verifier | undefined;
    let starting = false;
    function attach(next: Verifier) {
      if (!bound(pair) || verifier) return;
      verifier = next;
      const show = (value: ShowSasCallbacks) => {
        if (!bound(pair) || !callbacks.onSas) {
          value.cancel();
          return;
        }
        callbacks.onSas({
          conversationId: pair.conversationId,
          peer: { ...pair.peer },
          decimal: value.sas.decimal ?? [],
          emoji: value.sas.emoji ?? [],
          confirm: async () => {
            if (!(await pinsMatch(pair)) || !bound(pair)) {
              value.cancel();
              throw privateError();
            }
            await value.confirm();
          },
          reject: async () => {
            value.mismatch();
          },
        });
      };
      next.on(VerifierEvent.ShowSas, show);
      const alreadyShown = next.getShowSasCallbacks();
      if (alreadyShown) show(alreadyShown);
      void next.verify().catch(() => undefined);
    }
    const changed = () => {
      if (
        request.phase === VerificationPhase.Done ||
        request.phase === VerificationPhase.Cancelled
      ) {
        request.off(VerificationRequestEvent.Change, changed);
        if (active.get(pair.conversationId) === request)
          active.delete(pair.conversationId);
        if (alive()) callbacks.onTrustChanged?.(pair.conversationId);
        return;
      }
      if (!bound(pair)) return;
      if (request.phase === VerificationPhase.Started && request.verifier)
        attach(request.verifier);
      if (
        request.initiatedByMe &&
        request.phase === VerificationPhase.Ready &&
        !starting
      ) {
        starting = true;
        void request
          .startVerification(SAS)
          .then(attach)
          .catch(() => request.cancel().catch(() => undefined));
      }
    };
    request.on(VerificationRequestEvent.Change, changed);
    changed();
    if (
      !request.initiatedByMe &&
      request.phase === VerificationPhase.Requested
    ) {
      if (!callbacks.onVerificationRequest) {
        void request.cancel().catch(() => undefined);
        return;
      }
      callbacks.onVerificationRequest({
        conversationId: pair.conversationId,
        peer: { ...pair.peer },
        accept: async () => {
          if (!(await pinsMatch(pair)) || !bound(pair)) {
            await request.cancel();
            throw privateError();
          }
          await request.accept();
        },
        reject: () => request.cancel(),
      });
    }
  }

  try {
    const sdk = createClient({
      baseUrl: location.origin + MATRIX,
      userId: identity.userId,
      deviceId: identity.deviceId,
      accessToken: "decognito-same-origin",
      disableVoip: true,
      useAuthorizationHeader: true,
      fetchFn: matrixFetch,
      verificationMethods: [SAS],
      logger,
    });
    client = sdk;
    await sdk.initRustCrypto({ cryptoDatabasePrefix: store });
    if (!alive()) {
      sdk.stopClient();
      throw privateError();
    }
    const crypto = sdk.getCrypto();
    if (!crypto) throw privateError();
    crypto.setTrustCrossSignedDevices(false);
    const keys = { ...identity, ...(await crypto.getOwnDeviceKeys()) };
    if (!KEY.test(keys.ed25519) || !KEY.test(keys.curve25519) || !alive())
      throw privateError();
    sdk.on(ClientEvent.ReceivedToDeviceMessage, (value) => {
      void receive(value).catch(() => callbacks.onUnavailable?.());
    });
    sdk.on(ClientEvent.Sync, (state) => {
      if (!alive()) return;
      if (state === SyncState.Error) callbacks.onUnavailable?.();
      if (state === SyncState.Prepared || state === SyncState.Syncing) {
        callbacks.onSync?.();
      }
    });
    sdk.on(CryptoEvent.VerificationRequestReceived, (request) => {
      if (
        !alive() ||
        request.roomId ||
        request.isSelfVerification ||
        request.initiatedByMe
      )
        return;
      const pair = [...peers.values()].find(
        ({ peer }) =>
          peer.userId === request.otherUserId &&
          peer.deviceId === request.otherDeviceId,
      );
      const mailboxRequest = offered.some(
        ({ conversationId, event }) =>
          conversationId === pair?.conversationId &&
          event.type === "m.key.verification.request" &&
          event.sender === request.otherUserId &&
          event.content.transaction_id === request.transactionId,
      );
      if (
        !pair ||
        !mailboxRequest ||
        active.has(pair.conversationId) ||
        !bound(pair)
      )
        return;
      watchVerification(request, pair);
    });
    // startClient schedules sync but does not wait for an accepted response.
    // Starting UI from Prepared avoids a local-only crypto initialization
    // looking ready. The app's signed-key confirmation is separately required.
    const ready = new Promise<void>((resolve, reject) => {
      const finish = (success: boolean) => {
        clearTimeout(timer);
        scope.signal.removeEventListener("abort", stopWaiting);
        sdk.off(ClientEvent.Sync, started);
        if (success) resolve();
        else reject(privateError());
      };
      const stopWaiting = () => finish(false);
      const started = (state: SyncState) => {
        if (state === SyncState.Prepared) finish(true);
      };
      const timer = setTimeout(stopWaiting, 15_000);
      sdk.on(ClientEvent.Sync, started);
      scope.signal.addEventListener("abort", stopWaiting, { once: true });
      if (!alive()) stopWaiting();
    });
    await Promise.all([
      sdk.startClient({
        disablePresence: true,
        initialSyncLimit: 0,
        pollTimeout: 3000,
        lazyLoadMembers: false,
      }),
      ready,
    ]);
    if (!alive()) {
      sdk.stopClient();
      throw privateError();
    }

    return {
      keys: { ...keys },
      setPeers(next) {
        const updated = new Map<string, PrivatePeer>();
        for (const pair of next) {
          if (
            pair.peer.userId === identity.userId ||
            !pair.roomId.startsWith("!") ||
            !KEY.test(pair.peer.curve25519) ||
            !KEY.test(pair.peer.ed25519)
          )
            continue;
          const previous = peers.get(pair.conversationId);
          updated.set(
            pair.conversationId,
            previous &&
              previous.roomId === pair.roomId &&
              sameDevice(previous.peer, pair.peer)
              ? previous
              : { ...pair, peer: { ...pair.peer } },
          );
        }
        for (const [id, request] of active) {
          if (updated.get(id) === peers.get(id)) continue;
          active.delete(id);
          if (typeof request !== "symbol")
            void request.cancel().catch(() => undefined);
        }
        peers = updated;
        for (const [id, item] of sending) {
          const pair = peers.get(item.conversationId);
          if (!pair || !sameDevice(pair.peer, item.peer)) sending.delete(id);
        }
        for (const [id, item] of awaitingHistory) {
          if (peers.get(item.pair.conversationId) !== item.pair)
            awaitingHistory.delete(id);
        }
      },
      async isVerified(peer) {
        const pair = pairFor(peer);
        try {
          return Boolean(pair && (await verified(pair)));
        } catch {
          return false;
        }
      },
      async verifyPeer(peer) {
        const pair = pairFor(peer);
        if (!pair || active.has(pair.conversationId)) throw privateError();
        const token = Symbol();
        active.set(pair.conversationId, token);
        try {
          await waitForVerificationPeer(sdk, pair);
          if (active.get(pair.conversationId) !== token || !bound(pair))
            throw privateError();
          // Do not retry this operation after it may have been accepted.
          const request = await crypto.requestDeviceVerification(
            peer.userId,
            peer.deviceId,
          );
          if (!bound(pair)) {
            void request.cancel().catch(() => undefined);
            throw privateError();
          }
          watchVerification(request, pair);
        } finally {
          if (active.get(pair.conversationId) === token)
            active.delete(pair.conversationId);
        }
      },
      async sendText(
        conversationId,
        peer,
        text,
        id = globalThis.crypto.randomUUID(),
      ) {
        const pair = peers.get(conversationId);
        if (
          sendBusy ||
          !pair ||
          !sameDevice(pair.peer, peer) ||
          !validText(text) ||
          !UUID.test(id)
        )
          throw privateError();
        sendBusy = true;
        try {
          if (!(await verified(pair))) throw privateError();
          let item = sending.get(id);
          if (
            item &&
            (item.conversationId !== conversationId ||
              !sameDevice(item.peer, peer) ||
              item.text !== text)
          )
            throw privateError();
          if (!item) {
            if (sending.size >= 16) throw privateError();
            const batch = await crypto.encryptToDeviceMessages(
              MESSAGE,
              [{ userId: peer.userId, deviceId: peer.deviceId }],
              { id, conversationId, text },
            );
            const only = batch.batch[0];
            if (
              batch.eventType !== "m.room.encrypted" ||
              batch.batch.length !== 1 ||
              !only ||
              only.userId !== peer.userId ||
              only.deviceId !== peer.deviceId ||
              only.payload.sender_key !== keys.curve25519 ||
              !object(only.payload.ciphertext) ||
              Object.keys(only.payload.ciphertext).length !== 1 ||
              !Object.hasOwn(only.payload.ciphertext, peer.curve25519)
            )
              throw privateError();
            item = { conversationId, peer: { ...peer }, text, batch };
            sending.set(id, item);
          }
          if (!(await verified(pair))) throw privateError();
          const result = await app(
            "/conversations/" +
              encodeURIComponent(conversationId) +
              "/messages",
            { id, envelope: item.batch },
          );
          if (
            !object(result) ||
            result.queued !== true ||
            result.id !== id ||
            !alive()
          )
            throw privateError();
          sending.delete(id);
          return id;
        } finally {
          sendBusy = false;
        }
      },
      stop: abort,
    };
  } catch {
    abort();
    throw privateError();
  } finally {
    initializing = false;
    if (!alive()) unlock();
  }
}
