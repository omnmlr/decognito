# Amplify competition: decision and remaining evidence

Checked December 12, 2026 against the [December 9 rules and event page](https://builder.aws.com/build/hackathons/f6996585-e410-3e91-911c-cffaf779e7ae/amplify-your-ideas?tab=rules). Open the **Rules** tab, not just the event overview. This is a preparation note for the [private discussion candidate](2026-12-12-backend.md), not a deployed system or an eligibility ruling.

## Which Amplify?

**Target the new AWS Amplify (Gen 3) Basic frontend. Do not depend on classic Hosting being accepted.** The rules require an Amplify frontend built on its free tier and actual use of the Amplify skill. They do not name a generation or require Amplify's database or sign-in. The event links to the new product, [AWS distinguishes the two services](https://docs.aws.amazon.com/amplify/latest/userguide/amplify-gen3-vs-amplify-hosting.html), and its [agent instructions](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.md) use the Gen 3 CLI. This is a conservative engineering choice, not a claim that classic is disqualified.

If considering classic, obtain a ruling on classic Hosting versus Gen 3 first. Separately confirm how the original-work condition treats previously visible source for an application not previously launched. Do not infer acceptance from a public repository or other entrants' descriptions. No organizer was contacted.

## Keep the application and the database

- The [earlier assessment](aws-amplify-compatibility.md) describes classic Hosting. Gen 3 can serve the Vite bundle, but its [static routing rules](https://docs.aws.amazon.com/amplify/latest/userguide/migrate-app.md) cannot reverse-proxy an external API or apply custom headers. A redirect, browser-side cross-origin fetch or permissive CORS is not an equivalent fix.
- Evaluate an **isolated transport wrapper**, not a rewrite of Svelte views: build Decognito normally, package its shell and assets with the [supported SvelteKit adapter](https://docs.aws.amazon.com/amplify/latest/userguide/sveltekit-support.md), and route the existing relative API through server endpoints. [Hook headers only apply to dynamic responses](https://docs.aws.amazon.com/amplify/latest/userguide/custom-headers.md). Do not rely on them for files served directly by the CDN. Check every delivered object, including errors, notices, the brand and hashed assets. Keep the current co-served launcher as the baseline.
- Preserve the browser's exact Origin and distinct Set-Cookie fields through a fixed, authenticated HTTPS upstream. No redirect following, no replacement Origin, no CORS or cookie relaxation. Return API misses as JSON, never the app shell. Enforce [no-store](https://docs.aws.amazon.com/amplify/latest/userguide/caching.html) on the shell, API and errors. Cache only fingerprinted public assets as immutable. Keep synthetic fixtures, upstream secrets and production state out of the browser bundle.
- Keep Node/Hono, native Argon2id and one SQLite writer on durable local storage outside ephemeral frontend compute. Basic lacks VPC connectivity. An external endpoint must authenticate the server hop, reject direct traffic outside that trust boundary, and have a reviewed client-address and abuse-control policy. A loopback rehearsal does not supply these. No approved durable host or bill is assumed. Do not substitute an ephemeral database, weaken authentication or permit signups to make the demo work.

## Local feasibility, not a hosting trial

The replay used [d382b46](https://github.com/omnmlr/decognito/commit/d382b46d2932fcb570941139ecf08eb45217cffb), Node 24.22.3, SvelteKit 3.5.2 and `@aws-amplifygen3/adapter-sveltekit@1.0.0`. The generated Node entry point served the unchanged Vite app and forwarded API calls to the real Hono launcher. All **20 public files (356,935 bytes)** matched byte for byte across two builds and the served responses.

- **97 direct HTTP requests to the adapter on loopback:** 86 covered files, routing, Origin, sessions, publishing, outage and restart; 11 covered the write limit, 429 with Retry-After and replay of a prior receipt.
- **Separate TLS 1.3 browser run:** Chrome for Testing 159.0.8154.6 verified the local certificate against a disposable trust store. Two isolated contexts at 1360 and 390 px retained independent Secure cookies after sign-in and refresh. Signing one viewer out left the other signed in. TLS ended at the loopback listener. Both service hops were local HTTP.

To repeat the [asset comparison](../operations/release-assets.md), build a clean checkout of that revision and run `node scripts/verify-release-assets.ts dist`. For the full replay, use the separately retained, source-only harness outside the checkout. On Linux x64 with npm 11.19.1, OpenSSL, NSS `certutil` and all locked packages cached, run from the harness directory:

```sh
sha256sum -c SHA256SUMS
npm_config_offline=true sh replay.sh /absolute/path/to/clean-checkout /absolute/path/to/chrome-headless-shell
```

The harness uses synthetic data. No AWS edge, external HTTPS origin, physical device or paid resource was tested. This is neither Agent Toolkit skill-use proof nor an organizer ruling.

## Privacy and cost before any cloud action

[Basic](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html) is USD 0 for Amplify within its limits, not a promise of a free system. Builds and server rendering share 5 vCPU-hours and 400 GB-hours per billing cycle. Exhaustion can pause server compute and block builds. The external service, storage, DNS and CloudWatch can cost extra. Check headroom through judging, cost limits and exposure before making a resource. Do not use a preview deployment as a private staging shortcut: [deployment URLs default to public](https://docs.aws.amazon.com/amplify/latest/userguide/migrate-app.md).

[Access logs](https://docs.aws.amazon.com/amplify/latest/userguide/using-access-logs.md) can include client IP, path and query string. Production defaults to 5% delivery to CloudWatch with one week of retention; other environments default off. AWS documents setting both CloudWatch and S3 sampling to zero per environment, including production, without specifying a paid-tier requirement. Verify the actual Basic settings and allow up to three minutes for propagation **before** admitting traffic. Changes apply prospectively only. Keep [managed firewall log delivery](https://docs.aws.amazon.com/amplify/latest/userguide/customize-your-app-firewall-monitor.md) off and verify that default separately.

[Runtime logs](https://docs.aws.amazon.com/amplify/latest/userguide/monitoring-runtime-logs.md) are different: AWS automatically forwards server stdout and stderr in every environment, without sampling or an off switch, with no expiry by default. Review provider and framework error handling, limit log access and retention, and prove synthetic credentials, search terms and report data are absent. Disabling access-log delivery would not establish zero provider visibility.

## Staging decision: no-go without owner approval

1. **Offline now:** verify the locked build, local replay and [restore rehearsal](../operations/restore-preflight.md). Document the origin trust boundary, request limits, durable writer, rollback plan and cost estimate. An offline pass does not authorize a cloud action, restore or promotion.
2. **Owner decision before connecting a repository, uploading code or creating resources:** approve an isolated account and region, named testers, private access on every URL, upstream host, log policy, spending ceiling and teardown deadline. Stop if the environment cannot be private from first deployment.
3. **Before test traffic:** verify that outsiders cannot reach any deployment URL. Confirm log delivery, retention and access controls. Use only synthetic accounts. Keep public enrollment closed.
4. **On the approved private stage:** repeat the [same-origin checks](aws-amplify-compatibility.md) cold and warm for two viewers and a guest. Verify TLS on both hops, upstream authentication, client addresses, cache separation, Origin rejection, rotation, revocation, 429, failure logs and rollback without reverting data. Inspect CDN-served `/_app/` files and errors separately. Browser `max-age` does not prove an edge hit; measure [shared caching](https://docs.aws.amazon.com/amplify/latest/userguide/caching.md) and compute usage against the agreed ceiling.

**Stop on any failed or unknown gate.** Passing does not authorize public deployment, feature activation, organizer contact or submission.

## Scoring access is an unresolved gate

The [launcher](../../server/index.ts) serves `Disallow: /` in robots.txt and sets an `X-Robots-Tag`; the [HTML](../../index.html) also requests no indexing or following. A working guest URL alone does not prove that the scoring client can access and exercise it. Confirm the scorer’s crawl and sign-in expectations before any release. Do not silently relax these controls or allow public enrollment.

## What to preserve for submission

1. Deadline: **January 15, 2027, 23:59 Pacific** (January 16, 08:59 WAT). Keep a working public Amplify URL accessible to both human and AI reviewers through judging, ending February 12, 23:59 Pacific (February 13, 08:59 WAT). Public deployment, spending, and activating gated features are separate decisions.
2. The event asks for proof of installing and using the AWS Agent Toolkit Amplify skill. AWS documents `aws agent-toolkit add-skill --skill-name aws-amplify`, then restarting the agent. Preserve dated, redacted installation and invocation evidence, the exact version, a real build decision and resulting diff, plus the corresponding test output and commit. This evidence format is a recommendation. Reading AWS documentation, adding an adapter package or retrospectively describing earlier work is **not** proof of skill use.
3. Link the public GitHub application and runnable README under an OSI-approved license ([AGPL-3.0](https://opensource.org/license/agpl-3.0) for this code; confirm separate asset rights). Choose one permitted category with its matching tag. Publish a Builder Center article of at least 500 words with links to the app, repository and video, the actual running cost, category, problem, build, insight, a useful tip and lessons for next time.
4. Make the demo shorter than three minutes. Mention the competition aloud and start its description with `#AWSAmplifyCompetition`. Use permitted material and a public YouTube, Vimeo, Facebook Video or Youku link. A private rehearsal is not a submission.

The December 12 assessment did not include account configuration, skill use, a public URL, a hosting trial, expense approval or an organizer ruling.

## December 16: installed the Amplify skill and checked the build target

AWS CLI 2.44.0 ran from an isolated local installation after verification
against AWS's published signing key. The official command
`aws agent-toolkit add-skill --skill-name aws-amplify --agent codex`
reported installing Amplify skill v3. The installed skill file SHA-256 was
`14ff3d0279a0b3cd783ef6f13881cd97fbfe05a9ff7fe2bf0679a6974cfff551`.

The installed skill's framework, routing and access-control guides were used
to check packaging. The built browser assets call the relative `/api/v1`
endpoint. The Vite bundle alone had no Amplify compute manifest or Hono
service, and the skill confirms that a static rewrite does not forward the
external API or add headers. We rejected static-only deployment rather than
turning a working local app into a broken preview. The skill also documents
a Node adapter that can package a separate relay with `--route /api` and
`--static-dir dist`. It has not been validated for this app. An Amplify
access gate protects the frontend environment, not a separate Hono origin;
the origin needs a separately authenticated, reviewed HTTPS boundary.

This records genuine local skill installation and use in a build decision,
not competition verification or a cloud deployment. No account operation,
deployment URL, billing, organizer ruling or submission has been observed.
