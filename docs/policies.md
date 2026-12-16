# Public beta policies (draft)

Draft for qualified legal and safety review before any public launch. The operator, jurisdiction and private reporting contact still need owner decisions.

## Privacy

Decognito requires a username and password. The username is public. Optional bios and posts are public and may be copied, indexed and redistributed. The service stores your Argon2id password hash and short-lived session records. Authentication inputs reach the local service over the connection, and the application does not write the password to storage or logs. In the deployed system a correctly configured TLS endpoint would be able to process the requests.

The service stores private individual votes, saved discussions, blocks, channel preferences and reports. Ordinary users see public activity and aggregates. A service operator with database access can see stored public content and private settings. Infrastructure providers may see network addresses, endpoints, times, traffic volume and other connection details, according to the final service configuration. The preview uses process-local rate counters keyed by a salted network value and browser cookie, with no external scripts, analytics, email service or password checker.

Where the anonymous publishing gate is enabled, anonymous contributions show the shared name `@nobody` to other readers. They are not linked to a named profile. The service does retain the existing private writer ID for edits, deletion, blocking and moderation. DB operators can attribute the content, and writing style, timing, public copies or differences in visibility after blocking may still let a reader infer authorship. This is not anonymity from the operator or a promise of unlinkability.

Private messaging is not available. The intended service would relay only ciphertext with short queue retention. Devices would keep local history. Clearing browser data, losing a device or storage eviction can remove it. Encryption cannot protect against every compromised device or browser app update.

Deleting an identity removes its public profile, posts, reaction and vote rows, sessions, private settings and friendships. Removed replies leave a blank attribution-free place in the thread. The retired name and internal key remain to prevent reassignment. Ordinary reports are removed from the live queue when their reporter deletes their account or the reported target is deleted or retired, within the supported reporting scope. Moderation can keep a separate narrow audit of actions, times, reasons and case or discussion references. The dashboard does not disclose reporter IDs or the account behind anonymous replies. Moderators should not copy submitted report text or personal information into audit reasons. An audit review and retention period still need operator approval. The service accepts publication retries for 24 hours. Removing a post or reply clears its retry fingerprint and target, keeping a temporary duplicate-prevention receipt. Deleting the account clears its retry records. Expired records are removed when the service opens the database or next processes a publication. WAL files, backups and copies made by others have separate retention. The owner must confirm the legal basis and retention schedule before launch.

## Terms and community principles

The proposed public beta is for adults 18 and over. Keep your password safe and choose a username you can keep permanently. You are responsible for what you share and for getting permission to share other people's personal information. The service has no password recovery.

People can disagree. Harassment, credible threats, fraud, exploitation and spam are grounds for review. Use block and mute for your own boundaries, and use the relevant post, reply or profile report action to flag serious problems. Reports and downvotes do not trigger automatic suspensions. A human moderator may dismiss a report, remove or restore a discussion, or restrict or reinstate a named identity's ability to contribute publicly. Individual reply removal and private-message report handling are not available. Provide a private way to appeal and explain decisions without exposing the reporter or other people’s information. Do not publish private reports or sensitive evidence in public discussions.

Before launch, determine the operator and jurisdiction, controller and processor roles, data request and lawful process handling, applicable adult eligibility and child-safety obligations, reporter protection, emergency escalation, appeal, accessibility and data-retention obligations. A declaration during onboarding has limited assurance. These draft terms require qualified review.

## Before this draft can be published as policy

- Name the actual operator and publish the monitored private address for data
  requests, appeals and vulnerability disclosure. Do not ask for posts,
  passwords or account access in the public issue tracker.
- Confirm jurisdiction and obtain qualified review of the terms, privacy notice,
  audience and reporting obligations. Do not infer any of these from a hosting
  region or from the operator’s private contact details.
- Record the selected providers, actual log sampling and access, the retention
  and deletion periods for logs, reports, decision records and backups, and
  who handles escalations. Reconcile those settings with this notice before
  opening registration.

## Vulnerability disclosure

Share vulnerabilities privately with the owner through a channel you already trust. Include the affected version or source revision, the impact and enough detail to reproduce the issue safely with accounts and data you control. Exclude unrelated credentials and user data. Give the maintainer time to investigate before disclosing details. Before publication, the owner needs to set a monitored private reporting address, publish it in this policy and configure `/.well-known/security.txt`.
