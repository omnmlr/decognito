# Encrypted chat preview: browser evidence

**Scope:** a disposable loopback rehearsal of the compiled Svelte app, its Hono
API, the private SQLite message queue and a local Synapse relay. This is a
preview behind an explicit local flag; it is off by default. Public registration
remained closed. No public deployment or hosted beta is qualified by this run.

## What the rehearsal observed

An independent Chromium run used two separate browser profiles and Decognito
sign-ins on the integration snapshot `23387b5` (tree `d3980f1`). One profile ran
at desktop width, the other at 390 px. All accounts and messages were synthetic.

| Check               | Observed result                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent             | A request did not show a composer; accepting still did not unlock sending.                                                                                                                                      |
| Device verification | The two stock Matrix SDKs displayed the same numeric short authentication string in the app. Both testers confirmed it before either composer became available.                                                 |
| Offline delivery    | The sender submitted encrypted content while the recipient was offline. The application held one pending ciphertext item. The recipient decrypted it after reconnecting.                                        |
| Local receipt       | The pending ciphertext disappeared after local history was recorded and acknowledged. The original message was visible after reloading that browser.                                                            |
| Two-way exchange    | Each verified device decrypted a message from the other.                                                                                                                                                        |
| Blocking            | The chat disappeared for the blocking account; the other browser could no longer open a composer after refreshing. No deliverable payload remained.                                                             |
| Evidence boundary   | The synthetic plaintext was absent from inspected browser request bodies and sampled app and relay logs. Neither browser made an off-origin request. This is not a general logging or infrastructure guarantee. |

The earlier snapshot could show a retry prompt if verification started before
key discovery finished. The readiness fix waits for the exact room and peer
device keys from the stock SDK before initiating verification. A fresh,
independent run on snapshot `c1eb861` (tree `7ef0ccf`) passed after one Verify
click. That run also confirmed Shift+Enter inserts a newline, Enter during
composition does not send, and both participants left the exact tracking room
after blocking. Leaving is not physical erasure of relay metadata.

## Private HTTPS and restart

A fresh, independent run on `140c9f0` (tree `b4993ed`) repeated the
browser journey through Caddy with an isolated, trusted loopback HTTPS
certificate. It verified secure session cookies and kept registration closed.
Pending ciphertext remained available after restarting the Decognito process
while the recipient was offline. The recipient decrypted it after reconnecting,
and acknowledging it cleared the pending delivery item. Both directions,
reloading local history and blocking also passed. This does not qualify an
internet-facing deployment.

## What this preview does not promise

- **Queued** is relay acceptance, not delivered, read, or exactly once.
- Local history is readable by anyone with suitable access to that browser
  profile. Clearing it from **Chats** erases copies for every Decognito account
  on that browser profile, not copies on other devices. Signing out does not
  automatically erase history. Clearing browser data or losing a device can
  remove its only available local copy.
- Pending ciphertext expires from the live delivery queue. This is not a
  guarantee of forensic erasure from browser profiles, recipient copies,
  journals, snapshots or uncontrolled backups.
- Multi-device history transfer, Mutual Restore, Off the Record, groups,
  attachments, federation, read receipts, and private-message evidence reports
  are outside the verified preview. Account-level reporting is separate and
  does not expose private conversations to moderators.

Use the [local rehearsal and operator notes](../handoffs/private-messaging-preview.md)
for configuration and exact recovery boundaries and the
[Matrix research lab](../../labs/matrix-two-identity/README.md) for the earlier
synthetic work. Do not enable public registration or deploy on the strength of
this rehearsal.
