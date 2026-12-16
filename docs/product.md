# Product and architecture

Decognito serves people who want to discuss things publicly, communicate privately, or do both under a permanent pseudonym. The initial product is a lightweight, text-only web app. We require no real name, external account, email, phone number, behavior tracking or payment. Accounts have no recovery. Turning off the feed changes what an account sees; it does not hide that account’s public profile or posts.

## First implementation

The Svelte and Vite client uses a versioned same-origin Hono API. The local service runs on Node 24 with a single SQLite database. It keeps the browser client, application handlers and SQL migration in one repository. It uses explicit socket and database boundaries, a locked dependency graph, restartable migrations and plain text rendering. Markdown, rich HTML, link previews and external scripts are outside this build. Hono and the typed input schemas survive a runtime move. Storage and admission controls would require deliberate adaptation.

The public slice includes a 24-channel taxonomy, public profiles, asymmetric friends, mutual friends, blocks, public posts with author context, threaded replies, voting and reactions, polls, link sharing, saves, mutes and reports. Optional onboarding currently offers a public bio, generated initial avatar and private channel interests. Profile discovery uses public contributions and the viewer’s own explicit subscriptions without exposing other identities' private interests. The browser theme is a local preference. The app starts in dark mode, with light and system choices.

The public browsing routes are `/@username`, `/p/id` and `/c/channel`. The robots header, robots metadata and robots.txt discourage indexing. Public access remains possible and the platform cannot retract third-party copies. The development seed command creates fictional identities and discussions in a separate preview database. The normal application starts without sample content.

### Private interests API

`GET /api/v1/me/interests` returns only the signed-in identity’s own subscriptions as an alphabetically ordered `{"interests":["art","life"]}`. Use `PUT` at the same path to replace the entire set in one request. An empty list clears subscriptions. Unknown channels, duplicate entries or invalid input do not partially apply. Pins, mutes, other identities and public profile fields are unchanged. There is no selection history in this API; this is not a promise about existing backups.

Single-channel edits still use `PUT /api/v1/channels/{slug}`. A full-set write is for an explicit complete selection, not for replaying a stale settings screen: simultaneous writes are ordered by SQLite, with the last committed change winning. If the outcome of a save is uncertain, read back the current selection. The existing frontend’s optional onboarding has not yet switched to the batch API; bio is still a separate operation.

## Feed and discussion rules

- Interests is the default. For Interests and World, the newest 600 posts from the last 30 days are eligible. Rank by a recency score starting at 12 and declining by one every six hours, plus net votes clamped to −6 through +6. Interests adds eight points for a match to a subscribed channel. Break ties by creation timestamp then stable ID. No follower or personal trust score is involved.
- Friends shows chronological posts from accounts the viewer added. Latest, channel pages, profiles and Saved are chronological. The recent rank window is deliberately bounded. Latest and links allow access to older discussions. Offset pagination is bounded at 50 pages of 15 and may shift when posts change between requests.
- Search indexes public titles, bodies, author context and reply bodies with FTS5. It combines up to eight literal tokens with AND and caps candidates at 500 per source. Search has type, solved and unanswered filters and no external provider. Deleted replies show a placeholder if a thread links to them. Deleting a post also removes its replies.
- Users can tag one to three curated channels. A poll has two to six options and keeps its question and options fixed at publication. One vote per identity can be changed until a poll closes. Results are visible without voting. The service does not verify one person per identity.
- Blocking removes both friend links and blocks signed-in profile and discussion interactions between the two accounts. A block cannot stop signed-out reading of public content. Muting a discussion removes it from feed results without altering its public link. A report is recorded privately and never changes content visibility automatically.
- A username is 3 to 24 ASCII letters, digits and single hyphens. It starts and ends with a letter or digit. Input accepts either case and the service stores lowercase. The `@` appears in links and labels only. System names and authority labels such as `admin`, `support` and `moderator` are reserved, including numbered or hyphenated imitations covered by the shared policy. Registration and retirement reserve a name permanently. Profile links use `/@name`. Search accepts a partial handle. Hyphenated usernames require no change to the route structure.

### Public response fields

Live, visible replies have their own signed vote score and emoji reaction counts. A reader sees only their own vote and reaction flags; a deleted reply has no interaction summary. Reply interactions never add to a named profile's statistics. See [the backend contract](engineering/reply-interactions.md) for access, removal and pagination rules.

Profile detail and people discovery share an explicit list of public profile fields. Discussion detail and feeds do the same for posts. Adding an internal database query column does not add it to these responses. Public profile scores count net votes on named posts only and have a display floor of one. A signed-in owner can hide this aggregate from all public profile projections, including their own public view; the API returns null rather than the score. This does not change signed per-post scores, hide posts, or prevent someone from computing their own estimate from public posts. Poll choices, emoji reactions and reply voting do not contribute.

The current server adds `authorKind` and `canManage` to the explicit post/reply field lists. `author` is the actual public handle for `named`, the literal `nobody` for `anonymous`, and null for a `deleted` reply. A deleted reply remains in its thread with an empty body and no management capability. `canManage` is about the current session only; it contains no actor or device ID. The service authenticates every edit, delete and vote separately.

### Hosted registration and anonymous publishing

On a non-loopback HTTPS origin set `DECOGNITO_BETA_REGISTRATION=1` to open
registration, and `DECOGNITO_BETA_ANONYMOUS=1` to allow authenticated anonymous
posts and replies. Both are off by default and independent. Closing registration
does not sign people out, change anonymous bylines, or prevent existing accounts
from publishing anonymously when the separate feature is enabled. These switches
do not configure the reverse proxy, client-address trust, abuse resistance,
transport TLS or durable storage. Open the gates only after the deployment
acceptance checks. Do not seed a hosted database: startup refuses a database
marked as a demo on a non-loopback origin.

<a id="anonymous-publishing-opt-in-loopback-only"></a>

### Anonymous publishing

Either `DECOGNITO_ANONYMOUS_PREVIEW=1` on a configured loopback origin or the hosted HTTPS opt-in enables two separate creation paths: `POST /api/v1/anonymous/posts` and `POST /api/v1/anonymous/posts/{id}/replies`. Both require a signed-in session and a UUID `requestId`. The existing named routes remain available. The post and reply composers check `GET /api/v1/status` for `anonymousPublishing: true` before offering anonymous publication. They send that mode only to its dedicated route and keep the draft in the open composer if it is unavailable or the outcome is uncertain. They never fall back to the named route. Readers render a neutral, unlinked byline for anonymous content; owner controls follow the signed-in account, not the printed byline. This does not hide the account link from the service. This capability remains off by default.

Byline choice is fixed at creation. Named and anonymous retries share one 24-hour namespace per actor for posts and another for replies. Send the same normalized body, thread, request ID and mode on an immediate retry. A changed request or deleted target cannot be republished with the existing receipt. After expiry, do not automatically resubmit an uncertain result. Older named posts retain their original fingerprint comparison. Named replies without a request ID remain non-idempotent.

Anonymous posts are excluded from named profile counts, upvotes, channels, author filters, friends' feeds and people-discovery ranking. Channel and World can still list them by topic. Text search finds public content, not the hidden byline: a named discussion can still match the text of someone else's anonymous reply. Channel-wide totals remain public totals, not viewer-specific counts or per-author counts. Stored actor IDs enforce block rules for reads, parents, interactions and Unanswered. Muting or reporting a discussion uses the content ID; `nobody` is neither a user nor a blanket block target.

## Hosting and capacity

Development uses SQLite on one process and a loopback server. This branch has no Cloudflare deployment configuration. Before any deployment, choose a launcher and a trusted TLS reverse proxy, validate the network address boundary and review production anti-abuse and storage retention. On Cloudflare, keep static assets and public distribution there if useful. Node Argon2id is absent in Workers and the measured WASM work exceeds Free-plan CPU. Evaluate a memory-sized Node service or a reviewed PAKE deployment before committing to a hosting split. Test any D1 migration and deletion behavior on D1, including FTS5's individual options, instead of assuming full SQLite equivalence.

These planning estimates use 60 dynamic requests per monthly active identity, 120 rows read per request and 2.5 D1 rows written per dynamic request, counting index work. They reserve for auth, public reads, writes and eventual messaging overhead, but exclude heavy crawlers and attack traffic. A peak day is twice the daily average. For eventual sockets, assume 20% daily active and 15% of those concurrently online at peak. These are scenario inputs, not usage forecasts.

| Monthly active | Peak requests/day | D1 reads / writes per month | Peak sockets |   Illustrative Workers + D1 floor |
| -------------: | ----------------: | --------------------------: | -----------: | --------------------------------: |
|            100 |               400 |                  720k / 15k |            3 | $0 within modeled Free allowances |
|          1,000 |             4,000 |                 7.2M / 150k |           30 | $0 within modeled Free allowances |
|         10,000 |            40,000 |                  72M / 1.5M |          300 | $0 within modeled Free allowances |
|        100,000 |           400,000 |                  720M / 15M |        3,000 |                       About $5/mo |
|      2,000,000 |         8,000,000 |                14.4B / 300M |       60,000 |                  About $299.40/mo |

Free limits checked upstream include 100,000 Worker requests per day, 10 ms CPU per HTTP request, 128 MB shared isolate memory, 5M D1 row reads and 100,000 writes per day and 500 MB per DB. Paid illustration uses a $5 minimum, 10M included Worker requests, 30M included Worker CPU-ms, $0.30 per extra 1M requests, $0.02 per extra 1M CPU-ms at 5 ms average, 25B included D1 reads and $1 per 1M D1 writes above 50M. Storage, KDF service, logging, Durable Objects, backups, traffic outside assumptions and regional pricing are additional. Pricing is provisional and remains unapproved. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Durable Objects pricing and hibernation](https://developers.cloudflare.com/durable-objects/platform/pricing/)

Before launch, measure query rows, CPU, state growth, cache hit rate, admission and reconnection pressure with real staging traffic. Set spend alerts and cap expensive search and anonymous traffic at the edge. Reserve authentication and message admission ahead of optional feed workloads. Model eventual Durable Object costs from measured duration, wake-ups, frames and actual recipient devices, rather than socket count alone. No external search, federation, payments or speculative service split is required for local use.

## Measured local results

The [production frontend review](frontend-review/README.md) records current Chromium layout, accessibility, resource transfer and browser journey checks. The interface uses a self-hosted Recursive subset for expressive type and platform fonts for reading.

The in-process query benchmark ran 600 reads on a synthetic 100-identity, 2,000-post SQLite database with 10,000 replies and 10,000 votes. With 12 request lanes, the run completed in 1.14 seconds at about 525 responses per second. P95 by route ranged from 28 to 38 ms. This run uses an in-memory database with neither network overhead nor concurrent writers. It is not a production capacity estimate.

Community context is deferred while author context and reporting stabilize. Desktop Chromium, Firefox and WebKit runs are not physical-device evidence. Low-end Android and iPhone testing, a qualified policy review, operational reporting and appeals, staged load and cost validation, and independent security review remain open.
