import { z } from "zod";
import { request } from "./api";
import { usernamePattern } from "./usernames";

const base = "/private/messages";
const identity = z.object({
  userId: z.string().min(4).max(255).startsWith("@"),
  deviceId: z.string().min(1).max(128),
});
const matrixKey = z.string().regex(/^[A-Za-z0-9+/]{43}$/u);
const verifiedDevice = identity.extend({
  curve25519: matrixKey,
  ed25519: matrixKey,
});
const enrollment = identity.extend({
  curve25519: matrixKey.nullable(),
  ed25519: matrixKey.nullable(),
});
const consentId = z.string().uuid();
const status = z.object({ enabled: z.boolean() });
const device = z.object({ device: enrollment.nullable() });
const row = z.object({
  id: consentId,
  peer: z.object({ username: z.string().regex(usernamePattern) }),
  direction: z.enum(["incoming", "outgoing"]),
  state: z.enum(["pending", "accepted"]),
  peerDevice: verifiedDevice.nullable(),
  roomId: z.string().startsWith("!").max(255).nullable(),
  expiresAt: z.number().int().positive(),
});
const conversations = z.object({ conversations: z.array(row).max(100) });
const ok = z.object({ ok: z.literal(true) });

export type ChatRow = z.infer<typeof row>;
export type ChatDevice = z.infer<typeof enrollment>;

export const privateChats = {
  async status(signal: AbortSignal) {
    return status.parse(
      await request(base + "/status", "GET", undefined, signal),
    );
  },
  async device(signal: AbortSignal) {
    return device.parse(
      await request(base + "/device", "GET", undefined, signal),
    );
  },
  async enroll(password: string, signal: AbortSignal) {
    return device.parse(
      await request(base + "/device/enroll", "POST", { password }, signal),
    );
  },
  async confirm(signal: AbortSignal) {
    return device.parse(
      await request(base + "/device/confirm", "POST", {}, signal),
    );
  },
  async revoke(signal: AbortSignal) {
    return ok.parse(await request(base + "/device/revoke", "POST", {}, signal));
  },
  async list(signal: AbortSignal) {
    return conversations.parse(
      await request(base + "/conversations", "GET", undefined, signal),
    );
  },
  async create(username: string, signal: AbortSignal) {
    return z
      .object({ id: consentId })
      .parse(await request(base + "/requests", "POST", { username }, signal));
  },
  async block(username: string, signal: AbortSignal) {
    const name = z.string().regex(usernamePattern).parse(username);
    return ok.parse(
      await request(
        "/people/" + name + "/block",
        "PUT",
        { active: true },
        signal,
      ),
    );
  },
  async update(id: string, action: "accept" | "withdraw", signal: AbortSignal) {
    return ok.parse(
      await request(
        `${base}/requests/${consentId.parse(id)}/${action}`,
        "POST",
        {},
        signal,
      ),
    );
  },
};
