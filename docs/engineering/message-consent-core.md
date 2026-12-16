# One-to-one consent core

[The internal service](../../server/message-consent.ts) is **not mounted**.
It makes no Matrix requests, does not send or store messages, and cannot enable
the disabled Chats screen. It reuses ordinary authenticated Decognito sessions
and the existing account and block tables without a schema change.

A peer must explicitly accept a pending request from the original participant.
Both decisions pin the same two exact Matrix principals, devices and public
keys. The service requires an independently verified enrollment for each party
from a future trusted broker; it never derives an enrollment from a username,
a discovery response or request fields. The broker must return a different
generation after replacement or revocation, and must not bring an invalidated
generation back. The consent record stores internal app session IDs, not cookies,
bearers, private keys, messages or user-supplied routing URLs. A second app
session, changed keys or enrollment, a current block in either direction, a
retired account, expired or revoked session, unavailable broker and expiry deny
admission. Either participant can withdraw (or the recipient can decline) before
any transport. There is no matchmaking grant.

The in-memory map is bounded, with fixed per-identity limits and an operator
lifetime. Restart loses consent and grants nothing. This is not durable delivery
state. The true result of `permits` is a synchronous permission snapshot and
not a bearer grant or authorization to start network activity. An integration
must enforce the same rules at irrevocable submission and on the relay's
retry/dequeue paths. It must hook committed blocking into `invalidatePair`,
including block then unblock with no intervening chat operation. Browser
mutations must use the existing exact-Origin checks; route-level abuse budgets,
response minimization and an independent review remain required.

Run the focused tests locally using `npm test -- tests/message-consent.test.ts`.
They exercise real application session and block storage but a synthetic
enrollment source. They do not exercise Matrix encryption, endpoint consent
verification, key sharing, transport revocation, post-restart message recovery,
relay expiry or purging. Keep messaging unavailable until the separately
reviewed provider, enrollment, endpoint and hosted delivery controls are
integrated and accepted. Off the Record, device replacement/history restore,
multi-device and PQ claims are out of this core.

## Check the actual ciphertext recipient before admission

The unmounted `admitOlmBatch` method admits a validated copy of one supported
`m.room.encrypted` event from the pinned [Matrix JS SDK v45.2.0
`encryptToDeviceMessages` result](https://github.com/matrix-org/matrix-js-sdk/blob/v45.2.0/src/rust-crypto/rust-crypto.ts#L1572-L1613).
That SDK can resolve the current device key after the caller chose a device ID.
Check both the destination address and the actual recipient Curve25519 map key,
plus the sender pin and [Matrix v1.19 Olm v1 content shape](https://spec.matrix.org/v1.19/client-server-api/#olm).
An empty or multi-item batch, wildcard device, different algorithm, changed key
or additional recipient fails closed. [WASM v18.9.2](https://github.com/matrix-org/matrix-sdk-crypto-wasm/blob/v18.9.2/Cargo.lock)
emits the optional SDK field `org.matrix.msgid` as a [compact v4
UUID](https://github.com/ruma/ruma/blob/ruma-common-0.20.0/crates/ruma-common/src/identifiers/transaction_id.rs#L13-L22).
It is preserved as shipped, not used as a receipt, application ID or
authorization input. The syntax and recipient check is not
authentication, cryptographic integrity, successful decryption or delivery.
The recipient still needs its established Matrix SDK and independent exact
sender verification. A transport must use only the validated copy and enforce
authorization at the actual enqueue/send/dequeue boundary. Put a request byte
limit ahead of parsing; no legacy shape or default wider recipient set is
accepted on error.

The current browser lab intentionally separates the application-cookie host from
the Matrix bearer host. Do not relax that rule or add a catch-all Matrix proxy
to call it same-origin. A future private same-origin rehearsal needs an
explicitly mounted, reviewed relay boundary: independently authenticate the app
session, bind it to the exact Matrix login and device, never forward app cookies
or origin-sensitive headers to Matrix, and never accept an independently usable
Matrix bearer as Decognito authority. Prove revocation and allowed destinations
at actual transport admission. This source change supplies neither the
credential broker nor that transport and runs no Matrix/browser test.
