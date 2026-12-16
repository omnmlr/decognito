import { z } from "zod";
import type { MessageDevice } from "./message-consent.ts";

// Matrix JS SDK v45.2.0 CryptoApi.encryptToDeviceMessages returns a batch of
// public routing metadata and encrypted content. This policy accepts only the
// paired Olm v1 subset, never wildcard, group encryption or fallback plaintext.
// See https://spec.matrix.org/v1.19/client-server-api/#olm
const olmBatch = z.strictObject({
  eventType: z.literal("m.room.encrypted"),
  batch: z.tuple([
    z.strictObject({
      userId: z.string().max(255),
      deviceId: z.string().max(255),
      payload: z.strictObject({
        algorithm: z.literal("m.olm.v1.curve25519-aes-sha2"),
        sender_key: z.string().length(43),
        // WASM 18.9.2 emits Ruma TransactionId::new() in this optional,
        // unspecced field. It is not a receipt or authorization input.
        "org.matrix.msgid": z
          .string()
          .regex(/^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/)
          .optional(),
        ciphertext: z.record(
          z.string().length(43),
          z.strictObject({
            type: z.union([z.literal(0), z.literal(1)]),
            body: z
              .string()
              .min(1)
              .max(16_384)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/),
          }),
        ),
      }),
    }),
  ]),
});

/**
 * Validate the actual post-encryption envelope against consented public pins.
 * An accepted result is a validated copy of the plain data to serialize,
 * never the original request bytes or mutable SDK object. This does not prove ciphertext integrity, authorship
 * or decryptability. Only a recipient's established Matrix SDK can check that.
 */
export function approvedOlmEnvelope(
  value: unknown,
  from: MessageDevice,
  to: MessageDevice,
) {
  const result = olmBatch.safeParse(value);
  if (!result.success) return undefined;
  const [item] = result.data.batch;
  const keys = Object.keys(item.payload.ciphertext);
  return item.userId === to.userId &&
    item.deviceId === to.deviceId &&
    item.payload.sender_key === from.curve25519 &&
    keys.length === 1 &&
    keys[0] === to.curve25519
    ? result.data
    : undefined;
}
