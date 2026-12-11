# December 12: founder phone acceptance

**Scope:** test the discussion build on actual phones. No handset result has been recorded in this checklist. The frozen software baseline is [`445c91fbfd1eb4944ad786932147e0a062ca37a1`](https://github.com/omnmlr/decognito/commit/445c91fbfd1eb4944ad786932147e0a062ca37a1). A pass on one OS does not count for another or authorize public release.

## Before starting

1. Confirm [the exact baseline’s Verify workflow](https://github.com/omnmlr/decognito/actions/runs/48829664652), including Chromium, succeeded. If it is pending or failed, do not enter a release pass. Check out the SHA and confirm `git rev-parse HEAD`. Use Node 24.22 or newer in the supported 24.x line, the checked-in lockfile and a clean build directory:
   ```sh
   npm ci --ignore-scripts
   npm run build
   ```
   Optionally, on the trusted Linux build host, run `node scripts/verify-release-assets.ts dist`. A mismatch is a blocker until explained. This [package check](../operations/release-assets.md) does not verify a phone or deployment.
2. Use two disposable accounts and distinct browser profiles, not personal accounts. Start the packaged server with `npm start` from the repository root, using a new, private test database. For Android USB, use `HOST=127.0.0.1`, `PORT=3000`, `DECOGNITO_ORIGIN=http://localhost:3000` and an explicit disposable `DECOGNITO_DB` path. Leave preview flags unset on the first run. On the Unix/Web test host used for this run, set the environment for the process explicitly; the following example does not use a real database:
   ```sh
   qa=$(mktemp -d) || exit 1
   HOST=127.0.0.1 PORT=3000 DECOGNITO_ORIGIN=http://localhost:3000 \
     DECOGNITO_DB="$qa/discussion-qa.sqlite" npm start
   ```
3. **Android Chrome:** use a trusted test computer, a working data-capable USB cable and permission to pair. In desktop Chrome DevTools port forwarding, map device port 3000 to **localhost:3000** on that computer. Open **http://localhost:3000** on the phone. Do not substitute a LAN address, public tunnel or wildcard bind. If USB cannot carry data, mark Android blocked. [Chrome USB port forwarding](https://developer.chrome.com/docs/devtools/remote-debugging/local-server)
4. **iPhone Safari:** use only an already approved, privately reachable HTTPS origin whose certificate the phone legitimately trusts. Keep the backend bind and public registration restrictions intact. Pre-create disposable identities through approved local setup. A paired Mac’s Web Inspector is optional; it does not make the phone’s localhost refer to the Mac. If there is no such environment, mark iPhone blocked. Do not bypass certificate warnings or expose the development server. [Apple’s iOS inspection guide](https://developer.apple.com/documentation/safari-developer-tools/inspecting-ios)

## Record each scenario separately for each phone

| Scenario                              | What counts as a pass                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default capabilities and onboarding   | Built landing and shared discussion link load. Guest access stays limited. Synthetic registration works on the intentional loopback origin; registration is refused on a non-loopback HTTPS origin. Anonymous publishing and recommendation previews are unavailable by default. Neither Chats nor Match starts a private conversation.                   |
| Accounts and isolation                | Sign in as A, reload, switch to B and use Back. A’s private settings, drafts and pending actions never appear under B. Revoke one disposable session; it loses access while a different valid session still works.                                                                                                                                        |
| Public discussion                     | Publish a named post and reply; follow its share link, vote/react, edit or delete your own contribution, then reload. The displayed state matches the committed action. Check saved interests and hidden profile score from the owner and another account. Verify signed-in blocking; do not infer that a public post is hidden from signed-out visitors. |
| Touch, accessibility and connectivity | Try the system keyboard, Back, rotation, larger text, light/dark mode and TalkBack or VoiceOver. Record clipped controls, focus problems or unclear status messages. Go offline while viewing a discussion, reconnect and refresh. Unknown submission status must not be shown as confirmed or silently create a duplicate.                               |
| Optional anonymous publishing         | Use a **separate, explicitly enabled loopback-only** preview. Submit as anonymous, reconnect or retry the same draft, then check one contribution, an unlinked `@nobody` byline and correct owner controls. No named fallback or cross-account draft. If the preview is unavailable, record **blocked**, not an anonymous-feature pass.                   |
| Optional recommendation preview       | Leave the ordinary feed unchanged. Only if the separate authorized loopback preview is available, compare the same signed-in viewer’s Interests page and check that Feed Off is respected. A phone can establish usability, not recommendation quality.                                                                                                   |

## Restricted lanes: do not turn them on

**Messaging:** a discussion-build pass only establishes that DMs are unavailable. Any later private lab needs separately authenticated synthetic people and isolated device stores: independently verify a device, decline another, take the receiver offline, reconnect, cold-start, revoke a device and check which device can receive subsequent messages. Record relay acceptance separately from what the verified recipient actually recovered. No protected lab or verified-device procedure means **blocked**. Off the Record and Mutual Restore remain disabled; no deletion, selective-history, delivery or post-quantum guarantee follows from a phone run.

**Match:** the synthetic core is not a live route. Verify its default gate only. A later approved private exercise must cover explicit opt-in/withdrawal, two independent consents, expiry, blocking and account-switch isolation without exposing another person’s interests. No lab means **blocked**; do not broaden consent or enable live matching for this checklist.

**Record:** SHA, date/time, model, OS/browser version, access method, feature flags, scenario, **pass / fail / blocked**, expected vs actual and retry count. Use sanitized evidence only: no credentials, session cookies, verification codes, keys, message text or identifying screenshots. Stop on cross-account disclosure, unauthorized feature exposure or loss of a confirmed write. Remove USB forwarding, revoke temporary sessions and clear test data when finished.

Local proxy and graceful restart rehearsals used synthetic data, not these handsets. Phone acceptance cannot settle production TLS/proxy identity, abuse-control fairness, backup freshness and restore authority, moderation policy, messaging trust or paid infrastructure decisions.
