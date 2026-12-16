# Two-identity Matrix lab

Optional: [repeat the exchange gated by two real Decognito sessions](../session-binding/README.md#combined-browser-replay-private-opt-in). The unbound Matrix-only experiment remains independently runnable.

Two separately authenticated synthetic Matrix accounts exchange messages in both directions. The recipient account has a second signed-in device that is deliberately **not** trusted. This is an opt-in loopback experiment, not an application endpoint, a UI prototype or authorization to launch DMs. Decognito does not import it.

## Reproduce

Use Linux x86-64, CPython 3.12, Node 24.22+ (v24), and an unpacked compatible Chromium or Playwright’s own Chromium. The Python lock contains hashes for these platform wheels; do not silently drop hash checks on another platform. Run from this directory, not from the application root:

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install --require-hashes --only-binary=:all: -r requirements-linux-py312.lock
npm ci --ignore-scripts --no-audit --no-fund
npx playwright install --only-shell chromium
npm test
```

If the Playwright CDN is unavailable and a trusted local Chromium is installed, skip the browser download and run `CHROMIUM_BIN=/absolute/path/to/chromium npm test`. A non-default local Python environment can be selected with `SYNAPSE_PYTHON`. Dependencies and browser installation require network access; the test’s endpoints are loopback only. Do not provide accounts, domains, passwords, stores, databases or external homeservers. The server has no public-registration or federation listener and accepts no outside interfaces. The runner provisions two non-admin fixtures, uses random disposable passwords, disables presence and link previews, and removes its ephemeral homeserver and stores on normal completion. Use an isolated machine or container without untrusted local users; this is not a hostile multi-tenant sandbox. Do not publish logs or databases from failed runs.

## What is actually measured

1. Each of three isolated browser contexts logs in separately. The homeserver confirms session user/device IDs via `whoami`. Each has a separate SDK crypto store (IndexedDB with a fresh, in-memory storage key), identity key and login session. There are **two accounts, not three**.
2. The two primary devices initialize separate SDK cross-signing identities; the additional device stays unsigned. A private non-federating room starts encrypted with joined-only history. Using the official in-room `requestVerificationDM` workflow, the initiator requests and the intended peer accepts `m.sas.v1`. Independently generated SAS displays are read from each browser context. The test controller compares three decimal values and seven emoji without logging either display. In the negative run the simulated user deliberately presses “doesn't match,” even though the test fixtures actually match. Both parties must observe cancellation with `m.mismatched_sas`, no trust, and no sent content. A separate fresh fixture confirms both SDK prompts; both requests must reach Done, and both peers must gain verified-device status without calling `setDeviceVerified`. This tests the real SDK ceremony, not two humans independently recognizing one another.
3. Each verified recipient obtains the other sender’s fresh random plaintext marker from a decrypted event. The uninvolved device of the **same recipient account** receives the encrypted room events but no keys; the exact SDK failure must be `MEGOLM_KEY_WITHHELD_FOR_UNVERIFIED_DEVICE` in both directions. Other failure reasons do not pass.
4. For each event, the authenticated raw-event endpoint **and** a separate read-only query of its persisted Synapse SQLite row must contain an encrypted Megolm event without the marker. The browser request instrumentation additionally checks that neither marker appears literally in relay URLs or request bodies. This is not a forensic proof about every server subsystem. The relay still sees identifiers, membership, timestamps, ciphertext size and traffic patterns.
5. The runner fails on nonlocal page requests, client read-receipt uploads, or sync requests that do not explicitly request offline presence. These checks describe the observed flow, not every SDK feature. No push, receipt, typing, history restore, calling, notification, or production route is implemented by this lab. Normal self-registration must return 403.

[Accepted](evidence/chromium-sas-accepted.json) and [declined](evidence/chromium-sas-declined.json) runs contain no event IDs, participant names, raw SAS values, tokens, user message plaintexts or keys. [The previous baseline](evidence/chromium.json) compared endpoint fingerprints directly before the SDK’s local verification override; its results are not evidence of the interactive ceremony.

**Verification metadata is not message content.** The SDK’s standard in-room request, ready, start, acceptance, key, MAC, cancellation or completion messages can be visible to the relay as protocol events. The runner checks their types, rejects clear ordinary room messages and never records payloads. The relay can associate the devices and the verification event timing; do not claim the handshake is invisible. Two clean fixtures prevent a failed ceremony from passing on previously established trust. Immediate re-attempt after cancellation in the _same_ room is not qualified: one test attempt timed out waiting for readiness. No automatic fallback, retry or trust override is justified.

One machine and one Chromium build with isolated browser profiles are not two physical devices or a cross-engine compatibility result. Login to Matrix is not login to Decognito; a browser decrypting an event is not a durable, verified-device delivery acknowledgment. The standard runs use temporary stores and do not test persistence through restart. See the separate cold-restart test below.

## Private Node consent and Olm rehearsal

Run from the repository root with the root packages and the lab's locked npm and Synapse dependencies installed as above. A browser download is **not** needed for this rehearsal:

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --no-use-env-proxy --disable-warning=ExperimentalWarning labs/matrix-two-identity/src/run-consent-olm.mjs --private-loopback
```

Use `SYNAPSE_PYTHON` only to select another trusted local environment installed from the same hash-locked Python requirements. The command disables Node's environment proxy and does not pass ambient proxy or authentication variables to Synapse. Do not supply real accounts or reuse the lab directory as durable storage. The command makes an isolated private Synapse relay on loopback using the existing setup, with separately signed-in synthetic Matrix devices and disposable Node/WASM crypto stores. It cleans up and waits for the relay to exit before emitting the single sanitized JSON result. An uncatchable process or OS crash can prevent cleanup; do not share private scratch contents.

The harness also registers two accounts through the actual Decognito handler against an in-memory database, ends the auto-registration sessions, and starts two independent password sessions. It uses those cookies through an in-process Hono context and a fixture-only enrollment map of exact device public pins. The unmounted Decognito consent boundary denies a real Olm SDK batch while consent is pending, denies a copy with a mismatched device after acceptance, and permits exactly one encrypted request after the recipient agrees. The receiving SDK decrypts the exact marker and observes the expected sender public Curve25519 key. The harness then verifies that a withdrawal and, after fresh acceptance, the peer's ordinary Decognito logout each prevent another submission. No wire request is sent in those denied cases. The tracking room is private and non-federated, and is used to make the stock SDK track the other device, not as a Decognito chat room.

This evidence joins real Node/Synapse encryption and delivery with actual Decognito registration, login, logout and an unmounted consent check. The harness creates the enrollment pairing itself and can address its disposable relay directly; it is **not** a trusted enrollment broker, a relay that enforces Decognito session revocation, a browser/SAS verification run, or independently authenticated/durable delivery. It says nothing about retries, local history, retention, member abuse tools, or public messaging readiness. The relay still learns envelope metadata. Do not mount this harness or point it at an external relay.

## Private account-enrollment and revocation rehearsal

Use the same locked Synapse environment and root dependencies as the Node consent rehearsal. This is separate from the encryption and browser runs:

```sh
node --no-use-env-proxy --disable-warning=ExperimentalWarning labs/matrix-two-identity/src/run-account-enrollment.mjs --private-loopback
```

This runs a second disposable, loopback-only Synapse 1.167.0 instance with one exclusive random-handle namespace, no ordinary registration or password login, and no operational user accounts. It exercises the version-pinned legacy application-service login with registration `inhibit_login: true`, and exact-device appservice deletion without server-admin credentials or access to the device's bearer. Those operations pass under one configuration; the newer `msc4190_device_management` flag is **not** enabled, since it disables this legacy login path on the pinned version. See [Synapse's login implementation](https://github.com/element-hq/synapse/blob/v1.167.0/synapse/rest/client/login.py), [the exact-device endpoint](https://github.com/element-hq/synapse/blob/v1.167.0/synapse/rest/client/devices.py), and [Matrix application-service device management](https://spec.matrix.org/v1.17/application-service-api/#device-management).

The unmounted broker proves current Decognito session and fresh password, obtains an opaque account/device pair, and checks the provider's authenticated response for that exact non-guest pair. It refuses a second concurrently live app session from replacing the first device. After actual logout, a sweep removes the exact provider device; a fresh valid enrollment receives an unrelated opaque pair. Separate directly-issued provider credentials in the same fixture verify exact-device deletion makes the specific bearer fail, and that a different account's credential still worked after the first account logged out. The broker does not return any provider credential to its callers or offer a send/SDK proxy.

**Not a production authorization or recovery contract.** The association is process-local, checks identity and session rather than browser cryptographic keys, and is not wired to logout, block, browser reauthentication, or background delivery. A failed response can leave uncertain provider state; best-effort deletion does not allow re-enrollment for a quarantined slot and does not prove cancellation of a late provider request. A deployed lifecycle needs durable ownership/reconciliation, shared login work admission, bounded risk on process loss, and explicit expiry for encrypted messages and key traffic. The rehearsal does not exercise browser signup, SAS, server-side inbox expiry, retention, or history recovery. No probe opens an external listener or stores user data.

## Reconnect smoke test

With the same dependencies installed and from this directory, run:

```sh
DECOGNITO_APP_BINDING=1 node src/run.mjs --reconnect
```

After both Decognito sessions and Matrix devices are independently verified, the driver takes only B's browser context offline. A still submits through its normal verified path. The driver checks that the relay stored ciphertext for that event and that B's live timeline does not yet contain it. B reconnects, catches up using the same SDK store and decrypts the exact event once in the observed timeline. This is a same-browser reconnect check, not a durable receipt, end-to-end exactly-once guarantee, restart, new-device recovery or physical-device test. No read receipts or online presence are sent. Account switches and separate relay logout are still checked by the binding fixture.

## Cold-restart smoke test

Run with the same root, Python, lab and Chromium dependencies as the bound reconnect test:

```sh
DECOGNITO_APP_BINDING=1 node src/run.mjs --restart
```

B is the only device that uses a temporary persistent Chromium profile. Both accounts sign in and complete the standard SAS ceremony. B closes cleanly. The controller checks that the original Chromium process has exited, then A sends while B is gone. Before any B browser restarts, the controller checks that the authenticated relay event and its independently read persisted SQLite row contain ciphertext. A different Chromium process opens B's **same** profile. Before login, a different 32-byte key must fail to open the existing SDK encrypted IndexedDB store. B signs in again with its synthetic **Matrix** password and existing device ID, supplies the original store key, and **does not** bootstrap cross-signing or repeat SAS. B must retain the same fingerprint and a verified view of A's device, decrypt the exact missed event, and return an encrypted reply to A. The unsigned third device remains unable to decrypt either event. [Sanitized result](evidence/chromium-restart.json).

The 32-byte store key is random and held by the test controller across browser processes, then supplied only to that local page via Playwright; it is not saved to disk by the harness, sent to the relay, or derived from an app password. This is a controlled unlock fixture, **not** a deployable browser key-custody or account-recovery design. The process exits cleanly, not via a sudden crash. Node, the Decognito cookie fixture and the relay stay running. The checked final logout applies to the current Matrix bearer only; the earlier bearer discarded at restart is not separately tested. This does not demonstrate durable Delivered acknowledgments, retention or deletion guarantees, selective history restoration, mobile or cross-engine support, or more than one physical machine.

## Smallest next integration

| Stage                         | Concrete acceptance gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private account binding       | In an isolated build, provision two opaque messaging identities against distinct, reauthenticated Decognito test accounts through a reviewed standard identity-provider integration. Never derive device trust or restore keys from an account login. Do not reuse the application password in, or hand it to, the relay. Reject deactivated/unmapped accounts and stale sessions. No forum handles or anonymous-author mappings in Matrix identifiers.                                                                                                                                                                                       |
| Enrol and transport           | Repeat the already exercised SDK SAS workflow with two humans comparing the displays on separately controlled devices through a trusted out-of-band channel. Exercise cancellation, verified retry, persistence and revocation without weakening verification. Test a new unverified device of an already verified account, rotation/revocation, room-state changes, and attempted sends before verification. Only a verified device should receive fresh keys. Keep encryption required; never downgrade to plaintext. Keep a single crypto-store owner per device; exercise second tabs, restart and correct/wrong storage-unlock material. |
| Delivery and privacy          | “Sent” means relay acceptance. For “Delivered,” demonstrate an authenticated verified-device acknowledgment only **after** durable local encrypted storage. Verify it independently on restart, while the conversation remains unopened and read receipts/presence remain off. If no suitable established mechanism satisfies this contract, keep the status unavailable. No inference from online state, `/sync`, or `m.read`.                                                                                                                                                                                                               |
| Existing history and deletion | Never treat importing room/session keys, whole-account key backup, or a generic history bundle as selected-message consent. Prove selected, nonexpired messages only; excluded/deleted messages must not reappear after offline sync, edit, re-enrollment or restore. Audit SDK invite/join defaults. Until scoped semantics are demonstrated, leave Mutual Restore and user-visible deletion guarantees off.                                                                                                                                                                                                                                 |
| Go/no-go                      | Run the private suite on distinct real devices and supported browsers. Separately verify key custody, local cache/data cleanup, deny cross-account/unauthorized reads, and review upstream dependencies. Request a product decision before choosing classical-only launch versus waiting for a reviewed browser post-quantum stack. No launch based solely on this experiment.                                                                                                                                                                                                                                                                |

The lab uses classical Olm/Megolm, not post-quantum confidentiality. An adversary recording classical traffic now may be able to decrypt it later with a cryptographically relevant quantum computer. Migrating later does not undo old network captures. Signing-key/device trust against an already quantum-capable active adversary is a separate problem. The application must not claim either protection based on this test.

## Sources and licenses

- [Matrix v1.19 device verification and out-of-band trust](https://spec.matrix.org/v1.19/client-server-api/#device-verification), including cross-user in-room verification.
- [Matrix v1.19: end-to-end encryption](https://spec.matrix.org/v1.19/client-server-api/#end-to-end-encryption), [receipts](https://spec.matrix.org/v1.19/client-server-api/#receipts) and [redactions](https://spec.matrix.org/v1.19/client-server-api/#redactions).
- [Official Matrix JS SDK, pinned source](https://github.com/matrix-org/matrix-js-sdk/tree/be4be3b1ef80082a9963afbfaa462a2b1e39feff) and [device trust API](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/crypto-api/index.ts). The pinned source declares the WASM dependency. SDK and Rust crypto WASM package: Apache-2.0.
- [SDK invite path](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/client.ts#L4380-L4386) and [join path](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/client.ts#L2584-L2590) explain why selective restore needs separate controls.
- [Synapse upstream](https://github.com/element-hq/synapse) and [configuration reference](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html). Synapse 1.167.0 package declares AGPL-3.0-or-later OR LicenseRef-Element-Commercial. The lab uses Synapse as a standalone local process; it does not vendor or modify it. The application itself retains its existing license.
