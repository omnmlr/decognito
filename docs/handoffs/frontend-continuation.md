# Decognito frontend continuation

Updated December 12, 2026. This is the working frontend checkpoint. The [December 11 handoff](2026-12-11-luca.md) and [research index](2026-12-11-research-index.md) are historical evidence. Keep release restrictions in force.

## Starting point

- [PR #74](https://github.com/omnmlr/decognito/pull/74) merged at [`bb997fef1b4abc9898e45fa9a7bfd31fa82826ee`](https://github.com/omnmlr/decognito/commit/bb997fef1b4abc9898e45fa9a7bfd31fa82826ee). The reviewed tree `61cb14eb91a6018ec5dcd30b40d3b9e68e3ee45a` preserved Search focus after a new edit, caret movement, selection or keyboard return while results are pending. Untouched submissions still focus the heading. Removing a reply target now keeps the unsent draft; edit cancellation still restores its prior text and target.
- Both fixes were independently reviewed. Combined verification reused 450 browser checks (150 each Chromium, Firefox and WebKit), 209 unit/API tests, lint, Svelte diagnostics, build and the 19-file release-asset comparison. [Hosted PR Verify](https://github.com/omnmlr/decognito/actions/runs/48937385602) passed on the same tree. No API, feature gate or deployment changed.
- Android and iPhone acceptance is pending. Keep the [phone checklist](2026-12-12-device-acceptance.md) pinned to its existing discussion build unless the test scope is explicitly changed. Use real-device evidence separately from viewport emulation.

## Active audit lanes

1. **Visual direction and responsive UX:** walk through the rendered product in both themes at narrow mobile and desktop sizes. Preserve the [approved design](../../DESIGN.md), [voice](../../VOICE.md) and [integrated frontend](https://github.com/omnmlr/decognito/pull/3). Identify small, meaningful changes before proposing wider ones.
2. **Onboarding and account use:** exercise ordinary registration, sign-in, settings, recovery and account switching in isolated loopback sessions with fictional accounts. Keep authentication and privacy rules unchanged.
3. **Discussion and discovery:** use ordinary feeds, public Search, composition, reply and account-specific controls with fictional data. Check empty, delayed, offline and retry paths without claiming new recommendation, Match or chat capabilities.
4. **Accessibility and performance:** record keyboard and rendered narrow-layout checks; measure repeatable cold and warm behavior on ordinary product paths. Separate browser evidence from actual handset or assistive-technology results.

## Next steps

- Attach prioritized observations with exact revisions, browser and viewport details, reproduction steps and sanitized before/after evidence. Do not mark an audit area complete until its routes and limits are recorded.
- Take a verified issue through a focused branch, independent rendered review, relevant Chromium/Firefox/WebKit checks and hosted Verify against current main. Record the exact commit, outcome and remaining limits here.
- Record any API mismatch or dependency with Codex 2 in the [frontend integration register](../engineering/frontend-integration-register.md). Keep experiments isolated and leave public deployment, enrollment, operational messaging and Match disabled.
