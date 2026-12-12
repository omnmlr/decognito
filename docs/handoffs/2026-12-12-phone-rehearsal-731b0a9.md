# Private phone rehearsal: public discussions

[Verify 48999912931](https://github.com/omnmlr/decognito/actions/runs/48999912931) passed on [731b0a9](https://github.com/omnmlr/decognito/commit/731b0a9b42af8caf3d0199d1fe1f23d8afacdc23). **Android Chrome, TalkBack, iPhone Safari, VoiceOver and physical keyboard checks are pending.** CI and emulation do not count. This is not a release.

## Before pairing

Follow the [packaged build and connection instructions](2026-12-12-device-acceptance.md#before-starting), using the revision and run above instead of the historical baseline. Check `git rev-parse HEAD`. Use a fresh private database, disposable accounts A and B in separate profiles, a guest and synthetic text only. Leave previews off.

- **Android:** trusted USB data connection. Forward device port 3000 to host `localhost:3000` with Chrome DevTools. Bind only to `127.0.0.1`. Open `http://localhost:3000` on the phone.
- **iPhone:** already approved private HTTPS only, with a trusted certificate and pre-created test accounts. Keep non-loopback registration closed.

No safe path means **blocked**. Never substitute a LAN bind, public tunnel or certificate bypass.

## Run separately on each phone

Repeat with the platform screen reader. Check spoken names, state changes, reading order and reachable controls with the on-screen keyboard open. Rotate, enlarge text and switch themes. Record physical keyboard results separately.

1. **Session (#124).** During **Checking your session**, open **Public discussions**. No premature sign-in prompt. **New post** stays disabled until confirmation, then routes a guest to sign-in or opens the member editor. After a failed check, **Try again** must recheck rather than assume a guest.
2. **Excerpts (#123).** Use a long multiline post with right-to-left text and joined emoji. Feed and profile previews should wrap without broken characters, sideways scrolling or clipped controls. Open the title for the full text.
3. **Late results (#126).** From **Public discussions**, press Enter on **Latest**. Without further input, focus should reach **Discussions**. Repeat while loading: Tab to **Filter posts**, try Shift+Tab back, or tap the filter. Results must not steal focus or undo that choice.
4. **Branches (#121).** Make a four-level chain and a sibling. Fold an inner branch, then fold and reopen its parent. Check toggle focus and spoken state. The inner fold persists and its sibling remains readable. Expand it, follow **In reply to** on a deep reply and use **Back to reply**.
5. **Draft and receipt (#121, #125).** Tap **Reply**: caret and target visible, no extra frame. Keyboard activation gets one visible cue. Keep cues in forced colors. Type, follow the parent preview and use **Back to draft**. Check text and target. Post once as A. **View reply** must reach the confirmed child. Reload and check one copy. If a confirmed write fails to refresh, use **Reload replies**, not another post. Uncertain outcomes must not show success or resend automatically. #125 tests server receipt cleanup, not phone behavior.

## Boundaries and stop rules

Switch from A to B and use Back. B must not inherit A’s drafts, settings or owner controls. Public posts remain public. Messaging, Off the Record, Mutual Restore, Match, anonymous publishing and experimental ranking stay unavailable. #122 changed a wheel test only. In a separately authorized loopback preview only, `@nobody` must be unlinked with no named fallback. The service still knows the author.

**Stop** on disclosure, unexpected capability, duplicate or lost confirmed write. Record **pass / fail / blocked** per case with SHA, time, device, OS/browser versions, input, reader, connection, flags, expectation, outcome and retries. Missing equipment or an unobserved delay is not a pass. Omit credentials, cookies, keys, content, traces and identifying images. Revoke test sessions, remove forwarding and clear disposable data.

[Amplify gates](aws-amplify-competition.md#staging-decision-no-go-without-owner-approval) stand. Phones cannot verify provider logging, upstream TLS or costs. No staging or deployment is authorized.
