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
