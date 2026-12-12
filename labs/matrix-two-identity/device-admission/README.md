# Does the existing Matrix sharing policy require both people to approve a new device?

**No. Keep messaging disabled.** The original [browser test](../README.md) correctly withheld a key from an unsigned device. Here, after the two original identities trust each other, the owner alone signs a new device. That device recovers a fresh message from the peer without the peer ever approving it. This is a mismatch with Decognito's requirement and consistent with [Matrix cross-signing](https://spec.matrix.org/v1.19/client-server-api/#cross-signing).

## Reproduce

Use the repository's Node 24.22+ line. From the repository root install both existing locks. Only installation needs network access.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix labs/matrix-two-identity --ignore-scripts --no-audit --no-fund
lab=labs/matrix-two-identity/device-admission
node_modules/.bin/tsc -p "$lab"
node_modules/.bin/prettier --check "$lab"
node --test "$lab/compare.ts"
```

The comparison uses the [lab lock](../package-lock.json), in particular `@matrix-org/matrix-sdk-crypto-wasm` 18.9.2. It exercises the actual Rust crypto state machines under Node. The fixture substitutes in-memory Matrix API responses for transport. It needs no browser, Synapse, credentials, files of keys, private replays or app feature flags. Keep any failure logs private.

## Method and controls

- Each test opens fresh machines. Before any additional device exists, A and B use the SDK's `OtherUserIdentity.verify()` to establish prior identity trust. This skips the human authentication step. The fixture checks trust in both directions.
- All devices have distinct Ed25519 and Curve25519 keys. The fixture checks both keys seen by A against each new endpoint. Before and after sharing, only B's original device among the recipients holds private master, self-signing and user-signing keys. Added devices hold none of these. B can sign one using `Device.verify()`. A can separately set a local trust flag or block. These are SDK state inputs, never evidence of human consent.
- [JS SDK 45.2.0 defaults](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/rust-crypto/rust-crypto.ts#L131-L132) and [room encryption](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/rust-crypto/RoomEncryptor.ts#L273-L296) map the [browser lab](../src/client.mjs)'s blacklist of unverified devices, absent a room override, to `deviceBasedStrategy(true, false)`. The probe asserts equivalence to `onlyTrustedDevices()`. A second policy uses `identityBasedStrategy()`. Checking the intended peer's verification status alone does not test every destination of a room key.
- A calls the SDK's `shareRoomKey` for the first time **after** enrollment and encrypts one new random marker with joined history visibility. This does not exercise an existing room session, rotation or earlier messages. Recipients process the SDK's to-device events and attempt actual decryption with `TrustRequirement.CrossSigned` for the sender. Each positive result requires the exact marker. Each refusal requires `MissingRoomKey` and the exact withholding code. B's original device must recover in every case.

| B's action                     | A's local action       | New devices that recovered    |
| ------------------------------ | ---------------------- | ----------------------------- |
| No signature                   | None                   | None, `m.unverified`          |
| Sign X                         | None                   | X                             |
| Sign X, identity-based sharing | None                   | X                             |
| Sign X                         | Trust Y                | Both X and Y                  |
| Sign X and Y                   | Block X before sharing | Y only, X got `m.blacklisted` |
| Sign X                         | Trust X                | X                             |

The split case is decisive. Each added device received only one kind of trust and both recovered the same event. A prior local block works for a known device in this run. A list of blocked devices cannot by itself require positive approval for the next device. This experiment does not test replacing a key under a reused ID.

## Decision and checkpoint

2026-12-12 · `lab/device-admission` · base `a9d2b4cdfafc63ff883037a154f1b6de77733776`. Node 24.22.3, strict TypeScript and six of six expected observations passed. This is **negative evidence for bilateral admission**. Only this directory's [comparison](compare.ts), [type check](tsconfig.json), notes and a link from the parent lab are in scope. Keep isolated from product code and all live APIs.

Assume honest endpoints, trusted running code and previously authenticated identities. A relay or enrollment service may reorder, omit or substitute records. Even a cooperative transport sufficed for the counterexample. It does not show a relay forging signatures or breaking Matrix. Malicious browser code, compromised keys or a participant copying content defeat separate assumptions. Neither login nor [session binding](../../session-binding/README.md) supplies independent device approval.

Next, screen maintained endpoint implementations for enforcement **before** key distribution to any additional device, including one's own devices. [MLS authorization](https://www.rfc-editor.org/rfc/rfc9750.html#section-6.1) needs application policy. The [Wire comparison](../../../docs/handoffs/2026-12-11-research-index.md) placed that policy in a trusted adapter. Require independent review of a supported endpoint mechanism before a private browser trial. Exercise each single approval, split approvals, same-ID key change, concurrent enrollment during send, withdrawal, restart and revocation. Only both approvals for the exact device may unlock future traffic. Check both send directions and exclude prior history. No new protocol or SDK selection follows here.

## Related gates still closed

The initial executable milestone was `6fbd99aa93b953aed7129e473aa364bd2b030207`. The follow-up adds both key comparisons and private key custody checks requested in review. The following are source review and decisions using [prior evidence](../../../docs/handoffs/2026-12-11-research-index.md) and [security requirements](../../../docs/security.md#validation-gates). This probe measured only immediate synthetic decryption.

- **Delivery.** Preserve pending or unknown after a lost reply, distinguish relay acceptance, failure and expiry, and withhold any Delivered label. Even if an authenticated storage acknowledgment existed, an owner-signed extra device could be the wrong endpoint. Require verified device authorization and durable local recovery after interruption before such a claim. Recheck consent, blocks and session/device revocation on offline retry and dequeue. Test duplicate suppression across restart and transaction expiry separately. No presence or read receipts.
- **Mutual Restore.** The pinned [invite path](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/client.ts#L4380-L4388) skips sharing for joined or invited visibility, but falls back to shared if room state is missing. When eligible, [history sharing](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/rust-crypto/rust-crypto.ts#L1663-L1713) can fetch backup keys and upload a room bundle **before** the invitation completes. It takes a room and user, with identity-based distribution and no selected item list. [Join](https://github.com/matrix-org/matrix-js-sdk/blob/be4be3b1ef80082a9963afbfaa462a2b1e39feff/src/client.ts#L2584-L2590) can trigger import. Reject this route even for a trusted account. No bundle was sent here. Require authenticated original provenance, bilateral consent to exact items and device, deletion and expiry checks on resume, and safe interruption or revocation. A deliberate resend is new content.
- **Off the Record.** Consider only a separately approved limited-retention mode. Prior closing of both clients left relay ciphertext. Require both consents, stop new sends and queued retries on withdrawal or expiry, and measure residual data across browser restart, relay, provider storage and backups. No guarantee can recall participant copies.
- **Post-quantum migration.** In [libsignal's session initialization](https://github.com/signalapp/libsignal/blob/ed4fb2a9f2d5b531db2bc16ecf047533aad185f1/rust/protocol/src/ratchet.rs#L40-L153) both sides use PQXDH and initialize the sparse post-quantum ratchet with minimum version V1. This is a concrete migration reference. [External use is unsupported](https://github.com/signalapp/libsignal/blob/ed4fb2a9f2d5b531db2bc16ecf047533aad185f1/README.md#L19-L25). The Node bridge does not qualify browser delivery. Require independent review, mixed-version and rollback tests including offline queues and restore, and a separate authentication assessment. This classical Matrix run gives no post-quantum assurance. Migration cannot protect ciphertext already captured.
