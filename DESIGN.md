# Decognito design

## Product and identity

Decognito gives people a place to meet, talk and build a reputation under a permanent pseudonym. Make that understandable before asking for an identity. The account requires a username and password. No real name, email or phone number is required. People can publish posts and replies under their permanent username or the shared @nobody handle and neutral avatar. Reserve nobody for this purpose. Keep author attribution available to authorized owners and moderation systems. Public anonymous objects, profiles, lookups and scores must not reveal that relationship. Use [VOICE.md](VOICE.md) and [the current data boundaries](docs/security.md) for claims.

Use the lowercase typographic **decognito** wordmark. Set it in Recursive with `MONO .65`, `CASL .05`, weight 685 and tracking `-.06em`. Give it space, make it the home link where appropriate, and use a lowercase d for browser recognition. Omit branding from active conversations. Use Cog in the single approved placement below.

Use **[ Go decognito ]** for the signature action. Render the brackets visually and hide them from the accessible name. Explain the action through the surrounding identity copy. An example action has a 1 px silver outline, 6 px corners, a 51 px minimum height and roughly 17 px inline padding. Keep ordinary buttons descriptive and use the round silver send button inside a conversation.

### Cog on the signed-out landing page

Use the [original Cog artwork](public/brand/README.md) once, to the left of the existing lowercase wordmark, only after confirming the visitor is signed out. Reserve space during the check without fetching the image. Use a 20 CSS px square, a 7 px gap to the type and a 1 px downward optical adjustment. Leave at least 8 px clear of other nearby elements. Keep the silhouette and its direction unchanged. The headline, typography and primary action stay in their existing positions. If space is too tight, omit Cog rather than shrinking the wordmark or moving an action.

Use `cog-dark.svg` on the charcoal theme and `cog-light.svg` on the light theme. Follow the app theme, using the browser preference only when System is selected. The mark is decorative inside the existing home link: no extra label, focus target, hover behavior or action. Hide it in forced colors. Keep the wordmark and controls usable without images. Do not add a badge, animation, or any new artwork or expressions.

Keep the lowercase d favicon and other product surfaces unchanged. Do not use Cog in authenticated navigation, onboarding, empty states, messages, connection or account errors, privacy or security guidance, or anywhere it could suggest verification, protection or a speaker. The archived launcher and lockup assets are not part of this approval. Any separate promotional use or future placement needs its own review.

## Colour

Use a neutral charcoal canvas across the defining dark theme. Keep secondary surfaces for elements that benefit from separation, including incoming bubbles and the composer. Use soft silver for text and outgoing bubbles. Theme follows the browser when System is selected. Dark is the initial product choice.

| Role                        | Dark      | Light     |
| --------------------------- | --------- | --------- |
| Canvas                      | `#3D3D3D` | `#F3F2EF` |
| Composer / incoming surface | `#282828` | `#E6E4E0` |
| Deep surface                | `#1F1F1F` | `#D9D7D3` |
| Primary text                | `#DADCE0` | `#252525` |
| Secondary text              | `#C4C4C4` | `#414141` |
| Muted text                  | `#B9B9B9` | `#525252` |
| Decorative rule             | `#595959` | `#C8C6C2` |
| Control outline             | `#8C8C8C` | `#76736D` |
| Focus indicator             | `#ACACAC` | `#606060` |
| Outgoing / solid control    | `#DADCE0` | `#343434` |
| On outgoing                 | `#252525` | `#F4F4F4` |

The reference values come from the design brief. Dark primary text on canvas is 7.9:1, muted on canvas 5.5:1 and control outline on canvas 3.2:1. Treat decorative rules as visual separation only. Pair semantic colours with words or recognizable controls.

Give each keyboard target one visible cue. Use a 2 px ring, separated from filled actions. Draw over an input’s resting border, or use a 2 px leading rule for the active writing area in a shared editor. Password reveal owns its own ring instead of lighting up the whole field. For a direct click or tap, let the caret and selection indicate the active field without another frame or rule. Apply that restraint only to the targeted field, not the rest of the page. Restore the cue for keyboard navigation, shortcuts and keyboard-initiated focus transfers. Mark a focused heading with a short underline and a status destination with a leading rule. Keep native picker selection, pressed state and validation distinct. In forced colors, keep the focus cue even after a tap and use system colors.

## Type

Self-host Recursive for brand use. The current prototype proposes the platform system face for reading text and ordinary controls after comparing both renderings at phone size. Reserve expressive mono settings for the wordmark, signature action and landing headline. Use proportional handles and timestamps in conversations and discussions. Use system UI and installed writing-system and emoji fonts for unsupported glyphs. Give text containers permission to wrap and grow. Keep usernames, code points and credentials legible at the actual control size.

| Role                                    |    MONO |    CASL |      Weight | Size / line-height                     |
| --------------------------------------- | ------: | ------: | ----------: | -------------------------------------- |
| Reading, ordinary UI and chat metadata  |       0 |       0 |     400–650 | 13–16 px / 1.45–1.57                   |
| Discussion and message text (system UI) |       0 |       0 |         400 | 16 px / 1.45–1.57                      |
| Page heading (system UI)                |       0 |       0 |     650–680 | 25 px mobile, up to 50 px desktop      |
| Centered landing                        |     .62 |     .15 | 740 and 365 | Fluid to 83 px / 1.0, second line 1.13 |
| Control label (system UI)               |       0 |       0 |     520–650 | 15–16 px / 1.4                         |
| Signature and wordmark                  | .65–.88 | .05–.08 |     575–685 | 16–20 px / 1.4                         |

Recursive v1.085 offers MONO 0–1, CASL 0–1, wght 300–1000, slnt −15–0, and CRSV 0–1. Keep upright linear forms for reading. The proposed 76,452 B web subset keeps MONO 0–1, CASL 0–.32 and wght 350–760, with slnt and CRSV pinned to 0. A separate 31,552 B specimen exposes slant and cursive for comparison. It loads on the type specimen only. The Latin subset contains 231 mapped characters. Use platform fallback for other scripts until deferred language subsets earn their transfer cost. Maintain SIL OFL 1.1 attribution and filename provenance. [Recursive project](https://www.recursive.design/) · [Recursive v1.085 source and license](https://github.com/arrowtype/recursive/tree/6d491202cea5cf6a493ef710cbef2527b9b08939)

## Space and navigation

Use a base rhythm of 4, 8, 12, 16, 24, 32, 48 and 64 px. Broad gaps establish section relationships. Thin dividers mark groups of rows. Keep reading at roughly 56–68 characters per line and use a centered 640–720 px reading column. Use 18–48 px outer gutters, measured against the viewport. Full-width desktop layouts are earned by content with a clear simultaneous task.

Give mobile two primary destinations, Home and Chats, in a safe-area-aware bottom bar. Remove that bar in an active conversation. Keep profile and settings in the header avatar. Use a compact desktop header with Home and Chats. Place search and new conversation or publication controls in their relevant views. Preserve browser history, deep links, form focus and an unobscured composer when the viewport contracts. Keep current public links at `/@username`, `/p/id` and `/c/channel`. Proposed private routes need validation and authorization before integration. Preserve back, forward, refresh and deep links. Visible focus follows purposeful route changes and returns to the trigger after dismissing a dialog.

On the public landing, keep one signature action, a quiet sign-in link, Support us and essential legal and source links. At early home, show voluntary introduction, shared interests and username lookup as simple invitations. Give empty discussions one sentence and a meaningful way to start. Promote real discussions as participation grows. Removing the feed preserves connections and Chats. Use flat rows, bounded pages and contextual actions for public discussions.

## Conversation and discovery

Keep the active header to Back, the other identity and contextual options. Leave other identities’ online status, last seen and read receipts out of the interface. Keep optional typing and sound off by default if implemented. Use the desktop split at widths that support both conversation management and a readable conversation. Keep mobile Chats a separate route. Show requests separately, then pinned and recent threads as rows. Provide local search, archived and muted states, private nicknames and notes, drafts, and a preview preference. Treat unread counts as local state and clear them when a conversation is opened. Show neither a presence indicator nor another person’s read state.

Use a natural message width, capped at 84% of mobile history and 510 px on desktop. Within a speaker group use 3–4 px vertical gaps. Between speakers use 12–20 px. Use 12–14 px bubble radii and about 9 × 14 px padding. Preserve line breaks, wrap long unbroken text and detect direction per bubble. Use OS emoji input and device-rendered Unicode. Give the smiley control an accessible name. A full picker must be lazy, self-hosted and measured independently.

Place timestamp and confirmed delivery under a group. Sent is relay acceptance. Delivered requires durable recipient-device acknowledgement. Surface failures and a retry next to the failed message. Keep a short conversation close to the composer. When reading older history, keep the anchor stable as messages or pages arrive, and offer a jump to the newest. Use a text label for the composer, a 44 px minimum icon target and a 48 px circular send control. Let drafts wrap and expand, and handle virtual keyboards before shipping. Preserve line breaks during IME composition and when entering multi-line text. Retain drafts according to the confirmed local-storage policy.

Use named, keyboard-accessible context controls for reply, edit, reaction, copy, selection, deletion and reporting. Pinning, nicknames and private search stay local. A successfully deleted bubble ordinarily disappears. Only an affected reply needs a brief reference to unavailable content. Keep internal deletion records through sync and restore, support pending and failure states, and use accurate scope text for Delete for me and Request deletion for everyone.

Entering Match is voluntary. Offer Anywhere and Shared interests before entry. Wait, cancel, retry and opt into a global fallback without fictitious activity. Introductions require mutual acceptance and chat continuation requires its own applicable consent. Keep End chat, Block and Report reachable. Only verified backend state can authorize match transitions. Distinguish relay loss, ambiguous queue status and reconnection.

Explain message storage and Mutual Restore in context. Clearing browser data, device loss and storage eviction can remove local history. Explain browser private-mode storage limitations before relying on persistence. When history exists on another participating device, request an explicit share to a verified device. Show sender and recipient consent, device verification, pending, failure and unavailable states. Use wording approved against the actual implementation.

## Accessibility and behavior

- Use landmarks, headings, labels, fieldsets, native links and correctly named buttons. Provide a skip link, clear focus, visible labels when space permits and an equivalent input path for every pointer interaction.
- Use 44 px minimum targets for frequent controls and check WCAG 2.2 AA target size and spacing elsewhere. Check text contrast, control states, keyboard reach, focus visibility and content at 200% text resize and 320 px reflow. Test desktop zoom, physical keyboards and touch input.
- Design loading, empty, error, reconnect and success around the next task. Keep results and status messages readable and announce changes politely. Keep useful content and inputs when a recoverable request fails.
- Use motion sparingly for feedback and orientation. Respect reduced motion. Default to silence and defer any optional sound assets until enabled.
- Avoid nested cards, sequential icon grids, excessive pills, decorative labels, fake presence, invented activity, noisy layouts, terminal cosplay and identity marks in private conversations.

## Account and discussion rules

- Usernames contain 3–24 ASCII letters, digits or single hyphens. Start and end with a letter or digit. Canonicalize to lowercase and enforce permanent, case-insensitive uniqueness. Reserve @nobody against ordinary registration, including case variants.
- Passwords and passphrases require at least 20 characters. Prevent common or otherwise blocked passwords through engineering checks. Explain that password recovery is unavailable. Human verification needs explicit progress, failure, retry and successful states with accessible labels and announcements. Turnstile is the preferred candidate. The design uses local states only.
- Use one compact identity choice for posts and replies. Show @nobody without a navigable account link. Place management behind the existing private author boundary. Preserve authorization, abuse prevention, blocking and moderation through stable internal author identifiers.
- Show the cumulative public profile contribution score by default and offer a privacy switch. Clamp only the displayed cumulative score to 1. Keep underlying values accurate and individual discussion scores signed. Compute public aggregates from username-attributed contributions. Exclude anonymous activity, so neither totals nor profile histories reveal its authors. Avoid rankings and trustworthiness labels.

## Approved direction and implementation

The second brief sets the navigation, account rules, shared anonymous identity, score semantics and moderation boundaries. The approved [final prototype](https://github.com/omnmlr/decognito/tree/2327ec836a4f43d48aa209045b34fb34c3802653/design/exploration) combines a centered landing, editorial hierarchy for discussions and a compact desktop conversation list.

The Svelte integration uses the approved design for supported routes. Native browser and password-manager tools handle password generation. See the [frontend review](docs/frontend-review/README.md) for production-interface captures, backend requirements and verification. Anonymous introductions with mutual identity exchange, temporary links, optional conversation expiry, the privacy panel and Mutual Restore still require engineering and product approval.

## Approved screen groups

Flatten the preview chrome from the visual references. Use neutral charcoal with no outer device frame. Give privacy introduction a separate, visible read before credentials. Stack the two privacy groups on phones. The first three steps use a 420 px reading measure, 53 px tonal fields and 50 px full-width primary actions. Reserve the signature outline **Go decognito** for entry. Use **Create identity** below the full, wrapping permanent username, consequence and acknowledgement. After confirmed creation, continue directly to step four (initials, username and an optional public bio) and step five (private channel choices and **Enter Decognito**). Keep both skippable. Never ask a returning account to overwrite existing details as a new identity. Show the step next to its heading. On keyboard arrival use a short, high-contrast underline on the programmatically focused heading, not a full-line rectangle. Keep the complete focus ring on controls; password input and reveal button each own their cue. Confirm username permanence and password retention explicitly. Verification belongs on confirmation. Never suggest an availability or security guarantee from a visual state alone.

Public reading retains Interests, Friends, World and Latest with Saved as its own view. Put direct vote actions and native reaction chips on both cards and replies. Keep deeper branches readable with a bounded indent and an expandable continuation. Copy the canonical discussion link rather than the current feed address. Keep the same neutral @nobody avatar in posts, replies and author tools.

Desktop Chats can use up to 1760 px with a 248–350 px list and natural bubbles. Short threads start closer to the header on desktop. Remove the global tabs in conversation. Keep the mobile tabs fixed to the browser viewport while scrolling and tuck them away while editing text. Use the browser viewport’s safe-area and keyboard behavior together with the accessible focus order. See the [final review checklist](https://github.com/omnmlr/decognito/blob/2327ec836a4f43d48aa209045b34fb34c3802653/design/exploration/FINAL-REVIEW.md).

## Reading public replies

Keep a root reply’s author, text and actions in place while its branch folds. Use a separate disclosure button, not the prose or the connector, so selection and touch scrolling stay safe. Count live descendants in the pages this viewer has opened, excluding deleted placeholders. Say “loaded” while more pages remain. Do not infer an absent author or the reason an original reply is unavailable.

Connect nearby replies with inset authors and curved joins. Cap the indent after three levels on wide screens and two on phones. For later siblings and deeper replies, show a short excerpt with the public byline and a way to visit that exact parent and return. Use the same reference when choosing a reply target. Keep anonymous bylines unlinked. Reveal the destination’s ancestors for deep links, return actions and confirmed publications without reopening unrelated branches.

For a branch toggle, reply excerpt or return action, underline the action with a 2 px keyboard cue rather than framing the whole touch target. Clicking or tapping leaves no tile, outline or underline, even after keyboard use. Keep the full system-color focus outline in forced colors.

Keep keyboard focus on a branch toggle through collapse and expansion. After the reader requests another page, focus the newly arrived target, first new reply or relevant visible disclosure only if the reader still owns the request’s focus. Offer **View reply** only when the confirmed receipt matches a visible reply in the loaded pages. Never scan more pages automatically to find it.

## Reply editing

Editing an existing public reply temporarily puts aside any unsent ordinary reply, including its reply target. Canceling or successfully saving the edit restores that composition and does not post it. Keep it only in the mounted reply editor, never browser storage, a server draft endpoint or logs. Navigation, reload and leaving the signed-in discussion discard it. While a reply is being submitted, keep the editor focusable but read-only and prevent mode changes or duplicate submission; keep keyboard focus on the submit control instead of disabling it.

## Lazy Settings and post editor recovery

Show named loading and error states while Settings or the public post editor loads. A deliberate retry starts a fresh import without changing the route or remounting a successfully loaded form. Preserve unsent values in the current page, including content under a failed editor dialog. Keep Retry focused while waiting; move it to the loaded controls only if the reader has not moved focus elsewhere. Closing a dialog or navigating away cancels its UI updates.

Repeated module failures may be cached by the browser. Do not promise that another import can clear an evaluation failure. Offer a clearly warned, explicitly confirmed page reload only after retry fails, never automatically. Declining reload leaves the page and its unsent values alone. No draft persistence or new network endpoints are added.
