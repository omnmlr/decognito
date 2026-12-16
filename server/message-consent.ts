import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context } from "hono";
import { sessions, type Viewer } from "./auth.ts";
import { approvedOlmEnvelope } from "./olm-admission.ts";

// Public encryption identity, not key material used to decrypt.
export type MessageDevice = Readonly<{
  userId: string;
  deviceId: string;
  curve25519: string;
  ed25519: string;
}>;

// A trusted enrollment service must verify and supply this binding. Never infer
// it from a username, a first observation, Matrix profile data or request JSON.
export type MessageEnrollment = Readonly<{
  identity: string;
  session: string;
  // A broker must never reuse an enrollment generation after revocation.
  generation: string;
  device: MessageDevice;
}>;

type Consent = {
  sender: MessageEnrollment;
  recipient: MessageEnrollment;
  expires: number;
  accepted: boolean;
};

export type MessageConsentState =
  { state: "unavailable" } | { state: "pending" | "accepted"; request: string };

type Options = {
  secure: boolean;
  now: () => number;
  capacity: number;
  lifetimeMs: number;
  currentEnrollment: (identity: string) => MessageEnrollment | undefined;
};

const unavailable = (): MessageConsentState => ({ state: "unavailable" });
const key = /^[A-Za-z0-9+/]{43}$/;
const requestId = /^[0-9a-f-]{36}$/;
const exactDevice = (a: MessageDevice, b: MessageDevice) =>
  a.userId === b.userId &&
  a.deviceId === b.deviceId &&
  a.curve25519 === b.curve25519 &&
  a.ed25519 === b.ed25519;
const exactEnrollment = (a: MessageEnrollment, b: MessageEnrollment) =>
  a.identity === b.identity &&
  a.session === b.session &&
  a.generation === b.generation &&
  exactDevice(a.device, b.device);

// Not mounted in Decognito. This owns consent only, no network, plaintext,
// durable conversation history, credentials, key sharing or relay authorization.
export function createMessageConsent(db: DatabaseSync, options: Options) {
  const { capacity, lifetimeMs } = options;
  if (
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > 256 ||
    !Number.isSafeInteger(lifetimeMs) ||
    lifetimeMs < 1 ||
    lifetimeMs > 7 * 24 * 60 * 60_000
  )
    throw new RangeError("Invalid message consent limits");

  let now = 0;
  const auth = sessions(db, options.secure, () => now);
  const entries = new Map<string, Consent>();
  const active = db.prepare(
    `SELECT 1 FROM sessions s JOIN identities i ON i.id = s.identity_id
      WHERE s.id = ? AND i.id = ? AND s.expires_at > ? AND i.deleted_at IS NULL`,
  );
  const blocked = db.prepare(
    `SELECT 1 FROM blocks WHERE owner = ? AND target = ?
      UNION ALL SELECT 1 FROM blocks WHERE owner = ? AND target = ? LIMIT 1`,
  );
  const pairBlocked = (a: string, b: string) => blocked.get(a, b, b, a);

  function enrolled(identity: string): MessageEnrollment | undefined {
    try {
      const source = options.currentEnrollment(identity);
      if (!source || source.identity !== identity) return;
      const { session, generation, device } = source;
      if (
        !requestId.test(generation) ||
        !device.userId.startsWith("@") ||
        device.userId.length > 255 ||
        device.deviceId.length < 1 ||
        device.deviceId.length > 255 ||
        !key.test(device.curve25519) ||
        !key.test(device.ed25519) ||
        !active.get(session, identity, now)
      )
        return;
      // Keep only a private snapshot; broker-owned object mutations must
      // invalidate, not rewrite, earlier consent.
      return {
        identity,
        session,
        generation,
        device: {
          userId: device.userId,
          deviceId: device.deviceId,
          curve25519: device.curve25519,
          ed25519: device.ed25519,
        },
      };
    } catch {
      return;
    }
  }

  function valid(entry: Consent) {
    if (entry.expires <= now) return false;
    const a = enrolled(entry.sender.identity);
    const b = enrolled(entry.recipient.identity);
    return Boolean(
      a &&
      b &&
      exactEnrollment(a, entry.sender) &&
      exactEnrollment(b, entry.recipient) &&
      !pairBlocked(a.identity, b.identity),
    );
  }

  function refresh(c: Context): Viewer | undefined {
    const n = options.now();
    if (
      !Number.isSafeInteger(n) ||
      n < 0 ||
      n > Number.MAX_SAFE_INTEGER - lifetimeMs
    )
      return;
    now = Math.max(n, now);
    return auth.read(c);
  }

  const sameActor = (viewer: Viewer, enrollment: MessageEnrollment) =>
    viewer.id === enrollment.identity && viewer.session === enrollment.session;

  function request(
    c: Context,
    recipient: string,
    approvedOwn: MessageDevice,
    approvedPeer: MessageDevice,
  ) {
    const viewer = refresh(c);
    if (!viewer || viewer.id === recipient) return unavailable();
    const sender = enrolled(viewer.id);
    const peer = enrolled(recipient);
    if (
      !sender ||
      !peer ||
      !sameActor(viewer, sender) ||
      !exactDevice(approvedOwn, sender.device) ||
      !exactDevice(approvedPeer, peer.device) ||
      sender.device.userId === peer.device.userId ||
      pairBlocked(sender.identity, peer.identity)
    )
      return unavailable();

    let senderCount = 0;
    let peerCount = 0;
    for (const [id, entry] of entries) {
      if (!valid(entry)) {
        entries.delete(id);
        continue;
      }
      const includes = (id: string) =>
        entry.sender.identity === id || entry.recipient.identity === id;
      if (includes(sender.identity) && includes(peer.identity))
        return unavailable();
      if (includes(sender.identity)) senderCount++;
      if (includes(peer.identity)) peerCount++;
    }
    if (entries.size >= capacity || senderCount >= 8 || peerCount >= 8)
      return unavailable();

    const id = randomUUID();
    entries.set(id, {
      sender,
      recipient: peer,
      expires: now + lifetimeMs,
      accepted: false,
    });
    return { state: "pending", request: id } satisfies MessageConsentState;
  }

  function lookup(c: Context, id: string) {
    const viewer = refresh(c);
    if (!viewer || !requestId.test(id)) return;
    const entry = entries.get(id);
    if (!entry) return;
    if (!valid(entry)) {
      entries.delete(id);
      return;
    }
    if (sameActor(viewer, entry.sender))
      return { entry, own: entry.sender, other: entry.recipient };
    if (sameActor(viewer, entry.recipient))
      return { entry, own: entry.recipient, other: entry.sender };
  }

  function accept(
    c: Context,
    id: string,
    approvedOwn: MessageDevice,
    approvedPeer: MessageDevice,
  ) {
    const match = lookup(c, id);
    if (
      !match ||
      match.own !== match.entry.recipient ||
      !exactDevice(approvedOwn, match.own.device) ||
      !exactDevice(approvedPeer, match.other.device)
    )
      return unavailable();
    match.entry.accepted = true;
    return { state: "accepted", request: id } satisfies MessageConsentState;
  }

  function withdraw(c: Context, id: string) {
    return Boolean(lookup(c, id) && entries.delete(id));
  }

  // Call immediately before an independently enforced admission decision.
  // A true value is a snapshot, not a lease across awaits or other processes.
  function permits(
    c: Context,
    id: string,
    from: MessageDevice,
    to: MessageDevice,
  ): boolean {
    const match = lookup(c, id);
    return Boolean(
      match?.entry.accepted &&
      exactDevice(from, match.own.device) &&
      exactDevice(to, match.other.device),
    );
  }

  // A validated copy of the SDK result, not a client-supplied address or
  // the original request bytes. Requires separate, atomic relay admission.
  function admitOlmBatch(c: Context, id: string, batch: unknown) {
    const match = lookup(c, id);
    if (!match?.entry.accepted) return undefined;
    return approvedOlmEnvelope(batch, match.own.device, match.other.device);
  }

  // A future block mutation must invoke this in the sole writer's committed
  // lifecycle even if nobody accesses the conversation before an unblock.
  // This is for trusted app code, never the public request surface.
  function invalidatePair(a: string, b: string) {
    for (const [id, entry] of entries)
      if (
        (entry.sender.identity === a && entry.recipient.identity === b) ||
        (entry.sender.identity === b && entry.recipient.identity === a)
      )
        entries.delete(id);
  }

  return { request, accept, withdraw, permits, admitOlmBatch, invalidatePair };
}
