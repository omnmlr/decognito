# <picture><source media="(prefers-color-scheme: dark)" srcset="public/brand/cog-dark.svg"><img src="public/brand/cog-light.svg" alt="Cog" width="28" height="28"></picture> decognito

**Privacy-first social media. Built for the people, by the people.**

Pick a permanent username and join a discussion. No email, phone number, or
real name required. Follow the topics you choose, see how the feed is ranked,
and set your own boundaries with block, mute, and report.

**Go decognito.**

[Run locally](#run-locally) · [How your feed works](docs/algorithms.md) ·
[Self-host](#self-host) · [Contribute](#contribute)

## What you can do

- **Find your people and topics.** Explore channels, find public profiles, add
  friends, save discussions, and set private interests.
- **Join the conversation.** Start discussions, ask or answer questions, make
  polls, and add threaded replies, votes, or reactions. Public discussions can
  be read without an account.
- **Choose how to appear.** A named post shows your pseudonym. Where anonymous
  publishing is enabled, a post or reply has a neutral byline instead of linking
  to your profile. **Anonymous to other readers does not mean anonymous to the
  service operator.** The service keeps the account link to enforce ownership,
  blocks, and moderation. What you write or when you post can still identify you.
- **Make it yours.** Choose dark, light, or system appearance, change settings,
  or delete your account.

**Public beta status:** Decognito isn’t deployed. Public registration remains
closed. Hosted registration and anonymous publishing are separate opt-ins, off by
default. Private messaging and Match are not available for public use.

## Encrypted chats: local preview

The opt-in preview lets two Decognito identities send a message request, verify
their devices with a shared Matrix verification code, and exchange end-to-end
encrypted text. This is part of the real app, but it’s disabled by default and
only tested on loopback. It isn’t a deployment-ready messaging service.

An offline device can receive pending ciphertext when it reconnects before
expiry. Readable message history stays in the receiving browser profile, where
someone with access to that profile may be able to read it. **Chats** can clear
local copies even after sign-out; this doesn’t erase copies on another device.
**Queued** means the relay accepted a message, not that anyone received or read it.

[What was tested](docs/engineering/private-messaging-browser-evidence.md) ·
[Local rehearsal and operator notes](docs/handoffs/private-messaging-preview.md)

## See the app

![Public discussions on desktop in the light theme, showing a single sample question and a link to find people](docs/frontend-review/beta-preview/discussions-desktop.png)

These are screenshots of the compiled app on a disposable local instance.
The discussion and account are synthetic, not live beta activity.
[See the mobile landing screen](docs/frontend-review/beta-preview/landing-mobile.png).

## Honest recommendations

The default World feed ranks recent posts by age and community votes. Interests
also boosts channels you explicitly follow. Neither uses your browsing history.
Use Latest whenever you want chronological discussion instead.

The [ranking and Match index](docs/algorithms.md) links to the actual production
queries, formulas, eligibility rules and reproducible experiments. Synthetic
comparisons are not estimates of real-world satisfaction or fairness.

## The name and the mark

**decognito** is a take on _incognito_: show up as yourself without giving up
your real-world name. **Cog**, the mythical creature in the original logo, marks
that choice. The [brand guide](public/brand/README.md) explains the original
artwork, lowercase wordmark and how to represent an independent fork without
implying endorsement.

## Run locally

Use Node.js **24.22 or later in the Node 24 line** and npm. You don't need a
third-party account.

```sh
git clone https://github.com/omnmlr/decognito.git
cd decognito
npm ci --ignore-scripts
npm run dev
```

Open <http://localhost:3000>. The Svelte app and Hono API run on loopback,
with SQLite at `.data/decognito.sqlite` by default. New installations start
without sample accounts or discussions. For a **disposable loopback preview**
only, seed a separate database:

```sh
DECOGNITO_DB=.data/preview.sqlite npm run seed
DECOGNITO_DB=.data/preview.sqlite npm run dev
```

Never seed shared or public infrastructure, or expose the dev server through a
tunnel. Refer to [local builds and upgrades](docs/operations/local-release.md)
for existing databases and the packaged server.

## Self-host

Start with the [single-host HTTPS runbook](docs/operations/single-host.md).
It covers a private rehearsal, one durable SQLite writer, trusted ingress,
backups, restart verification, and gates to open registration. Use a separate
[moderator account and dashboard](docs/operations/moderation.md); ordinary
accounts do not get administrative access.

Before exposing an instance, independently review its security, registration
controls, and policy obligations. The
[policy drafts](docs/policies.md) do not establish the operator, contact,
jurisdiction, or provider for your deployment.

## Contribute

Fork the repository, run the local app, and use issues or pull requests for
reproducible bugs, focused changes, or feature proposals. The
[project guide](AGENTS.md) explains the build, verification commands and
repository boundaries. Useful areas for future work include device validation,
narrowly scoped moderation improvements, and further independent review of
[private messaging](docs/engineering/private-messaging-browser-evidence.md) and [Match](docs/algorithms.md#match-research-is-not-the-public-feed).

[Product](docs/product.md) · [Security and release checks](docs/security.md) ·
[API contract](docs/openapi.yaml) · [Brand and font notices](public/brand/README.md) ·
[Frontend verification](docs/frontend-review/README.md)

Source is licensed under [AGPL-3.0-only](LICENSE). You can use, study, modify
and run independent versions under that license, including for commercial use.
The official name and Cog artwork are covered by the separate
[brand policy](public/brand/README.md).
