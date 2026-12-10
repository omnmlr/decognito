# Decognito second design iteration

The unified prototype is available through [unified.html](unified.html). Serve this directory on loopback to open the interactive version.

```sh
python -m http.server 4176 --bind 127.0.0.1 --directory design/exploration
```

The prior [three directions](index.html) remain available. Their sample handles and account text use the current rules. The first review ZIP is an archival snapshot of that review.

## Composition and critique

- **Landing** retains the single centered reading path and one bracketed primary action. Expressive type remains concentrated here and in the compact wordmark.
- **Mobile Home** follows the reference’s wordmark/avatar header, one column of action rows, quiet discussions region and two bottom destinations. The contextual write button keeps posting reachable. Gutters, a 44 px baseline for controls and safe-area padding suit a browser viewport.
- **Mobile Chats** follows the reference’s compact title, immediately available local search, dedicated requests row, then pinned and recent threads. Align times and unread counts to the edge. Show a draft or muted treatment with text when useful. Give the list space to scroll below the fold while keeping Home and Chats reachable.
- **Desktop** gives populated discussions a generous reading column with discovery beside it. Active chat gets its wider conversation list with search and archive entry, while touch layouts use a separate Chats screen. The active header and approved bubbles, smiley and send affordance stay quiet.
- **Type** keeps Recursive for wide display text, the signature action and the wordmark. In the proportional Recursive trial, body copy still had the squared rhythm of the branding and the list preview lines felt dense at 390 px. The comparison shows the two Recursive settings and the selected platform system face at the same reading size. Use the system face for ordinary controls, handles, message text and long reading. It fits the visual reference and adds no font download.
- **Scope** keeps the approved two-destination structure and current account rules separate from deferred privacy concepts. The browser prototype uses session-only fictional state. “This device” labels describe the intended product behavior reviewed here.

## Engineering handoff

Compared against [PR 1](https://github.com/omnmlr/decognito/pull/1) at `414a9da` and [PR 2](https://github.com/omnmlr/decognito/pull/2) at `e32d6ab`. PR 2 aligns with the syntax and canonicalization for permanent usernames and with long passphrases. Follow the shared validator and session/auth paths when integrating. Its current reserved-name list does not include nobody. Coordinate reserving it and checking preexisting names before assigning the public handle. Backend branches were inspected without merging.

| Decision                             | Integration boundary                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| @nobody for posts and replies        | Send an explicit public presentation choice with an authenticated create request. Keep the real author on the authorization/moderation side. Public objects should expose the neutral name and avatar only, including reply trees and search. Cover profile, rankings, history, aggregation, cache keys and leaks via public author filters. |
| Private author management            | Scope listing, edit and delete through verified ownership. Moderation and blocking resolve the internal author without revealing that identity publicly.                                                                                                                                                                                     |
| Profile score                        | Maintain accurate signed underlying values. Build public rollups from username-attributed activity and honor privacy consistently across public views. Apply the 1-point floor only to the displayed cumulative score. Individual scores may be negative.                                                                                    |
| Human verification                   | Turnstile is the preferred candidate. Define placement, accessibility, token lifetime, server verification, retries and provider unavailability with engineering. This prototype only renders local verification states.                                                                                                                     |
| Conversation privacy and restoration | Validate mutual consent, invitation consumption and expiry, device authorization, retention, deletion and recovery independently. Default privacy copy to the actual behavior once it is verified.                                                                                                                                           |

## Starter discussions for maintainers

These are original editorial prompts for maintainers to review and publish themselves. Examples in the prototype are fictional and stay in the design fixtures.

1. **What small website do you still visit on purpose?** What keeps it in your bookmarks?
2. **What did someone teach you that you still do their way?** A little habit or shortcut is enough.
3. **What ordinary object has been worth repairing?** Tell us what broke, and what you learned by fixing it.
4. **What do you keep from the albums you love?** Possible poll choices include liner notes, a favorite track and a memory of where you first heard it.
5. **Where did you find good information when searching didn’t help?** Share how you knew you’d found a reliable answer.

## Review gate

Production integration awaits approval of the revised direction. Physical device, assistive-technology and production contract verification remain release work.

## Verification

Chromium 156 completed 168 layout checks across 320, 360, 390, 768, 1024 and 1440 px with no horizontal overflow, page errors or external requests. Six mobile views also fit at 320 px with text doubled. Axe reported no violations in the ten sampled mobile states. Interaction checks covered navigation, draft persistence, search, private chat actions, author controls, voting, polls, score privacy, preview privacy and verification recovery. The active composer fit a shortened 320 × 420 px viewport. Screenshots use 390 px mobile and 1440 px desktop widths. Tall mobile captures place the fixed navigation at the end of the full-page image to show content that would otherwise sit behind it in a stitched capture.
