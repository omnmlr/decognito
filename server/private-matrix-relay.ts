import { createPublicKey, verify } from "node:crypto";
import type { Slot } from "./private-message-store.ts";

type Obj = Record<string, unknown>;
export const object = (value: unknown): Obj | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : undefined;
const pin = /^[A-Za-z0-9+/]{43}$/;
const token = /^[A-Za-z0-9_-]{20,512}$/;
const proofType = "m.login.application_service";

export type PrivateMatrixRelaySettings = Readonly<{
  origin: URL;
  serverName: string;
  appserviceBearer: string;
}>;

function canonicalBase64(s: unknown, n: number): Buffer | undefined {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]+$/.test(s)) return;
  const bytes = Buffer.from(s, "base64");
  if (bytes.length === n && bytes.toString("base64").replace(/=+$/, "") === s)
    return bytes;
}

/** Matrix signs canonical JSON without signatures or unsigned metadata. This
 * deliberately accepts only the fixed, ASCII-keyed, SDK-v45.2 device shape, so
 * no general-purpose canonical JSON implementation or new crypto is needed. */
export function signedDevicePins(
  value: unknown,
  slot: Pick<Slot, "userId" | "deviceId">,
) {
  const source = object(value);
  const ed = "ed25519:" + slot.deviceId,
    curve = "curve25519:" + slot.deviceId;
  const keys = object(source?.keys),
    signatures = object(object(source?.signatures)?.[slot.userId]);
  const algorithms = source?.algorithms;
  const curve25519 = keys?.[curve],
    ed25519 = keys?.[ed];
  if (
    !source ||
    !keys ||
    Object.keys(keys).length !== 2 ||
    !signatures ||
    !Array.isArray(algorithms) ||
    algorithms.length !== 2 ||
    !algorithms.includes("m.olm.v1.curve25519-aes-sha2") ||
    !algorithms.includes("m.megolm.v1.aes-sha2") ||
    source.user_id !== slot.userId ||
    source.device_id !== slot.deviceId ||
    typeof curve25519 !== "string" ||
    typeof ed25519 !== "string" ||
    !pin.test(curve25519) ||
    !pin.test(ed25519) ||
    !canonicalBase64(curve25519, 32)
  )
    return;
  if (
    Object.keys(source).some(
      (k) =>
        ![
          "algorithms",
          "device_id",
          "keys",
          "user_id",
          "signatures",
          "unsigned",
        ].includes(k),
    )
  )
    return;
  const sig = canonicalBase64(signatures[ed], 64),
    publicKey = canonicalBase64(ed25519, 32);
  if (!sig || !publicKey) return;
  const canonical = JSON.stringify({
    algorithms,
    device_id: slot.deviceId,
    keys: { [curve]: curve25519, [ed]: ed25519 },
    user_id: slot.userId,
  });
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: publicKey.toString("base64url") },
    format: "jwk",
  });
  if (verify(null, Buffer.from(canonical), key, sig))
    return { curve25519, ed25519 };
}

export function createPrivateMatrixRelay(settings: PrivateMatrixRelaySettings) {
  const upstream = new URL(settings.origin);
  const { serverName, appserviceBearer } = settings;
  if (
    upstream.protocol !== "http:" ||
    upstream.hostname !== "127.0.0.1" ||
    !upstream.port ||
    upstream.pathname !== "/" ||
    upstream.search ||
    upstream.hash ||
    upstream.username ||
    upstream.password ||
    !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(serverName) ||
    !/^[a-f0-9]{64}$/.test(appserviceBearer) ||
    !process.execArgv.includes("--no-use-env-proxy") ||
    process.execArgv.includes("--use-env-proxy")
  )
    throw new Error("Invalid private Matrix loopback configuration");

  async function relay(
    method: string,
    path: string,
    secret: string | null,
    body?: object,
    timeout = 4000,
  ) {
    // Only a fixed authorized path is forwarded. Never send inbound cookies,
    // headers, caller-selected URL, redirect response, or device bearer back.
    const r = await fetch(new URL(path, upstream), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: {
        ...(secret ? { Authorization: "Bearer " + secret } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (
      !r.body ||
      !r.headers.get("content-type")?.toLowerCase().includes("application/json")
    ) {
      await r.body?.cancel();
      throw new Error("Invalid relay response");
    }
    const input = r.body.getReader();
    const fragments: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await input.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 512_000)
          throw new Error("Relay response exceeds its admitted size");
        fragments.push(part.value);
      }
    } finally {
      await input.cancel().catch(() => undefined);
    }
    const parsed = object(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(fragments),
        ),
      ),
    );
    if (!parsed) throw new Error("Invalid relay JSON");
    return { status: r.status, json: parsed };
  }

  async function required(
    method: string,
    path: string,
    secret: string,
    body?: object,
  ) {
    const result = await relay(method, path, secret, body);
    if (result.status !== 200)
      throw new Error("Unexpected private Matrix response");
    return result.json;
  }

  async function register(slot: Slot) {
    const localpart = slot.userId.slice(1).split(":")[0];
    const result = await required(
      "POST",
      "/_matrix/client/v3/register",
      appserviceBearer,
      {
        type: proofType,
        username: localpart,
        inhibit_login: true,
      },
    );
    if (result.user_id !== slot.userId || result.access_token !== undefined)
      throw new Error("Unexpected private Matrix account");
  }

  async function issue(slot: Slot) {
    const result = await required(
      "POST",
      "/_matrix/client/v3/login",
      appserviceBearer,
      {
        type: proofType,
        identifier: { type: "m.id.user", user: slot.userId },
        device_id: slot.deviceId,
      },
    );
    const bearer = result.access_token;
    if (
      result.user_id !== slot.userId ||
      result.device_id !== slot.deviceId ||
      typeof bearer !== "string" ||
      !token.test(bearer) ||
      result.refresh_token !== undefined
    )
      throw new Error("Unexpected private Matrix device");
    const who = await required(
      "GET",
      "/_matrix/client/v3/account/whoami",
      bearer,
    );
    if (
      who.user_id !== slot.userId ||
      who.device_id !== slot.deviceId ||
      who.is_guest !== false
    )
      throw new Error("Invalid private Matrix device association");
    return bearer;
  }

  async function remove(slot: Pick<Slot, "userId" | "deviceId">) {
    const r = await relay(
      "DELETE",
      "/_matrix/client/v3/devices/" +
        encodeURIComponent(slot.deviceId) +
        "?user_id=" +
        encodeURIComponent(slot.userId),
      appserviceBearer,
      {},
    );
    // Synapse's exact appservice device DELETE is idempotent when the device
    // has already been removed; accept only successful provider settlement.
    return r.status === 200;
  }

  async function pins(s: Slot) {
    if (!s.bearer) return;
    const result = await required(
      "POST",
      "/_matrix/client/v3/keys/query",
      s.bearer,
      { device_keys: { [s.userId]: [s.deviceId] } },
    );
    return signedDevicePins(
      object(object(result.device_keys)?.[s.userId])?.[s.deviceId],
      s,
    );
  }

  async function pairRoom(
    a: Slot,
    b: Slot,
    created: (roomId: string) => boolean,
    beginInvite: (roomId: string) => boolean,
    mayJoin: (roomId: string) => boolean,
  ) {
    if (!a.bearer || !b.bearer) return;
    const result = await required(
      "POST",
      "/_matrix/client/v3/createRoom",
      a.bearer,
      {
        preset: "private_chat",
        visibility: "private",
        creation_content: { "m.federate": false },
        initial_state: [
          {
            type: "m.room.encryption",
            state_key: "",
            content: { algorithm: "m.megolm.v1.aes-sha2" },
          },
        ],
      },
    );
    const roomId = result.room_id;
    if (
      typeof roomId !== "string" ||
      !/^![A-Za-z0-9._~+\-:]{1,240}$/.test(roomId)
    )
      return;
    if (!created(roomId) || !beginInvite(roomId)) return;
    await required(
      "POST",
      "/_matrix/client/v3/rooms/" + encodeURIComponent(roomId) + "/invite",
      a.bearer,
      { user_id: b.userId },
    );
    if (!mayJoin(roomId)) return;
    const joined = await required(
      "POST",
      "/_matrix/client/v3/join/" + encodeURIComponent(roomId),
      b.bearer,
      {},
    );
    return joined.room_id === roomId ? roomId : undefined;
  }
  async function leaveExactRoom(roomId: string, users: readonly string[]) {
    for (const user of users) {
      const result = await relay(
        "POST",
        "/_matrix/client/v3/rooms/" +
          encodeURIComponent(roomId) +
          "/leave?user_id=" +
          encodeURIComponent(user),
        appserviceBearer,
        {},
      );
      if (result.status !== 200) return false;
    }
    return true;
  }
  return { relay, register, issue, remove, pins, pairRoom, leaveExactRoom };
}
