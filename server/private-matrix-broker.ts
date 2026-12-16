// Deliberately unmounted. This provisions/revokes a device, not crypto keys,
// contacts, message delivery, or authority to call arbitrary Matrix endpoints.
import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { admission, sessions, verifyPassword } from "./auth.ts";

const appserviceLogin = "m.login.application_service";
const minute = 60_000;

type Address = Readonly<{ userId: string; deviceId: string }>;
type Result =
  { state: "unavailable" } | { state: "provisioned"; address: Address };
type Slot = Readonly<{ session: string; address: Address }> & {
  state: "provisioning" | "provisioned" | "revoking" | "uncertain";
  cancel?: true;
};

// The remote setup is separate: exclusive `dc_<32 hex>` user namespace on
// Synapse 1.167.0, closed federation, ordinary registration and password
// disabled. This caller can never select an upstream URL, path or identity.
export function createPrivateMatrixBroker(
  db: DatabaseSync,
  options: {
    readonly relay: URL;
    readonly serverName: string;
    readonly appserviceBearer: string;
    readonly capacity: number;
    readonly now?: () => number;
  },
) {
  const relay = new URL(options.relay);
  const { serverName, appserviceBearer, capacity } = options;
  if (
    relay.protocol !== "http:" ||
    relay.hostname !== "127.0.0.1" ||
    !relay.port ||
    relay.pathname !== "/" ||
    relay.search ||
    relay.hash ||
    relay.username ||
    relay.password ||
    !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(serverName) ||
    !/^[a-f0-9]{64}$/.test(appserviceBearer) ||
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > 128
  )
    throw new Error("Invalid private Matrix broker configuration");
  // This environment variant deliberately supports only direct Node loopback.
  if (
    !process.execArgv.includes("--no-use-env-proxy") ||
    process.execArgv.includes("--use-env-proxy")
  )
    throw new Error(
      "Start Node with --no-use-env-proxy for private Matrix enrollment",
    );

  const now = options.now ?? Date.now;
  const auth = sessions(db, true, now);
  const limits = admission(now);
  const slots = new Map<string, Slot>();
  const passwordFor = db.prepare(
    "SELECT password FROM identities WHERE id = ? AND deleted_at IS NULL",
  );
  const exactSession = db.prepare(
    `SELECT 1 FROM sessions AS s JOIN identities AS i ON s.identity_id = i.id
      WHERE s.id = ? AND i.id = ? AND s.expires_at > ? AND i.deleted_at IS NULL`,
  );

  async function relayCall(
    method: "POST" | "DELETE" | "GET",
    path: string,
    bearer: string,
    body?: object,
  ) {
    const response = await fetch(new URL(path, relay), {
      method,
      headers: {
        Authorization: "Bearer " + bearer,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    if (response.status !== 200)
      throw new Error("Private Matrix operation refused");
    return response;
  }

  async function issue(address: Address) {
    const localpart = address.userId.slice(1).split(":")[0];
    const registered = await relayCall(
      "POST",
      "/_matrix/client/v3/register",
      appserviceBearer,
      {
        type: appserviceLogin,
        username: localpart,
        inhibit_login: true,
      },
    );
    const reg = await registered.json();
    if (reg.user_id !== address.userId || reg.access_token !== undefined)
      throw new Error();
    const signed = await relayCall(
      "POST",
      "/_matrix/client/v3/login",
      appserviceBearer,
      {
        type: appserviceLogin,
        identifier: { type: "m.id.user", user: address.userId },
        device_id: address.deviceId,
      },
    );
    const proof = await signed.json();
    if (
      proof.user_id !== address.userId ||
      proof.device_id !== address.deviceId ||
      typeof proof.access_token !== "string" ||
      !/^[a-zA-Z0-9_-]{20,512}$/.test(proof.access_token) ||
      proof.refresh_token !== undefined
    )
      throw new Error();
    const account = await relayCall(
      "GET",
      "/_matrix/client/v3/account/whoami",
      proof.access_token,
    );
    const owner = await account.json();
    if (
      owner.user_id !== address.userId ||
      owner.device_id !== address.deviceId ||
      owner.is_guest !== false
    ) {
      throw new Error();
    }
  }

  async function deleteDevice(address: Address) {
    // MSC4190, verified on the locked provider. No user bearer or homeserver
    // admin credential; exact device impersonation target stays in namespace.
    await relayCall(
      "DELETE",
      "/_matrix/client/v3/devices/" +
        encodeURIComponent(address.deviceId) +
        "?user_id=" +
        encodeURIComponent(address.userId),
      appserviceBearer,
      {},
    );
  }

  async function revokeSlot(identity: string, slot: Slot, uncertain: boolean) {
    slot.state = "revoking";
    try {
      await deleteDevice(slot.address);
      // A transport timeout may leave an issuance that settles after DELETE.
      // Never re-provision this identity on a mere best-effort cleanup.
      if (!uncertain) {
        slots.delete(identity);
        return true;
      }
    } catch {
      // Do not expose provider details or enrollment identifiers to callers.
    }
    slot.state = "uncertain";
    return false;
  }

  const unavailable = { state: "unavailable" } as const;

  async function enroll(c: Context, password: string): Promise<Result> {
    const original = auth.read(c);
    if (
      !original ||
      slots.has(original.id) ||
      slots.size >= capacity ||
      typeof password !== "string" ||
      password.length < 1 ||
      password.length > 1024 ||
      limits.budget("matrix-reauth", original.id, 5, 10 * minute)
    )
      return unavailable;
    const digest = passwordFor.get(original.id)?.password;
    if (typeof digest !== "string") return unavailable;
    const verified = await limits.work(() => verifyPassword(digest, password));
    // Nothing caller-controlled identifies the account/session/device. Recheck
    // after KDF, and again after network I/O before the association is usable.
    if (
      !verified ||
      !exactSession.get(original.session, original.id, now()) ||
      passwordFor.get(original.id)?.password !== digest ||
      slots.has(original.id) ||
      slots.size >= capacity
    )
      return unavailable;
    const address = Object.freeze({
      userId: "@dc_" + randomBytes(16).toString("hex") + ":" + serverName,
      deviceId: "D" + randomBytes(16).toString("hex"),
    });
    const slot: Slot = {
      address,
      session: original.session,
      state: "provisioning",
    };
    slots.set(original.id, slot);
    try {
      await issue(address);
    } catch {
      await revokeSlot(original.id, slot, true);
      return unavailable;
    }
    if (
      slot.cancel ||
      !exactSession.get(original.session, original.id, now()) ||
      passwordFor.get(original.id)?.password !== digest
    ) {
      await revokeSlot(original.id, slot, false);
      return unavailable;
    }
    slot.state = "provisioned";
    return { state: "provisioned", address };
  }

  // Call exclusively from a trusted session lifecycle. A committed DB logout
  // must make the slot unusable synchronously; do not claim relay revocation
  // until provider success. No credential or key leaves this module.
  async function revokeSession(
    identity: string,
    session: string,
  ): Promise<boolean> {
    const slot = slots.get(identity);
    if (!slot || slot.session !== session || slot.state === "revoking")
      return false;
    if (slot.state === "provisioning") {
      slot.cancel = true;
      return false; // Enroll owns settlement/cleanup.
    }
    return revokeSlot(identity, slot, slot.state === "uncertain");
  }

  async function sweepExpired(): Promise<void> {
    for (const [identity, slot] of slots) {
      if (!exactSession.get(slot.session, identity, now())) {
        await revokeSession(identity, slot.session);
      }
    }
  }

  return { enroll, revokeSession, sweepExpired };
}
