# Preview policies

Draft for qualified legal and safety review before any public launch. The operator, jurisdiction and private reporting contact still need owner decisions.

## Privacy

Decognito requires a username and password. The username is public. Optional bios and posts are public and may be copied, indexed and redistributed. The service stores your Argon2id password hash and short-lived session records. Authentication inputs reach the local service over the connection, and the application does not write the password to storage or logs. In the deployed system a correctly configured TLS endpoint would be able to process the requests.

The service stores private individual votes, saved discussions, blocks, channel preferences and reports. Ordinary users see public activity and aggregates. A service operator with database access can see stored public content and private settings. Infrastructure providers may see network addresses, endpoints, times, traffic volume and other connection details, according to the final service configuration. The preview uses process-local rate counters keyed by a salted network value and browser cookie, with no external scripts, analytics, email service or password checker.

In the opt-in local discussion API, anonymous contributions show the shared name `@nobody` to other readers. They are not linked to a named profile. The service does retain the existing private writer ID for edits, deletion, blocking and moderation. DB operators can attribute the content, and writing style, timing, public copies or differences in visibility after blocking may still let a reader infer authorship. This is not anonymity from the operator or a promise of unlinkability.

Messages are unavailable in this preview. The intended service would relay only ciphertext with short queue retention. Devices would keep local history. Clearing browser data, losing a device or storage eviction can remove it. Encryption cannot protect against every compromised device or browser app update.

Deleting an identity removes its public profile, posts, reaction and vote rows, sessions, private settings and friendships. Removed replies leave a blank attribution-free place in the thread. The retired name and internal key remain to prevent reassignment. Reports disappear when the reporter deletes their account or the reported post is deleted. The preview has no separate moderation archive. The service accepts publication retries for 24 hours. Removing a post or reply clears its retry fingerprint and target, keeping a temporary duplicate-prevention receipt. Deleting the account clears its retry records. Expired records are removed when the service opens the database or next processes a publication. WAL files, backups and copies made by others have separate retention. The owner must confirm the legal basis and retention schedule before launch.

## Terms and community principles

This preview is for adults 18 and over. Keep your password safe and choose a username you can keep permanently. You are responsible for what you share and for getting permission to share other people's personal information. The service has no password recovery.

People can disagree. Harassment, credible threats, fraud, exploitation and spam are grounds for review. Use block and mute for your own boundaries, and use the report action to flag serious problems. Reports and downvotes do not trigger automatic suspensions. Any future service restriction should be narrow, reviewed by a human, explained to the affected user and subject to appropriate appeal. Do not publish private reports or sensitive evidence in public discussions.

Before launch, determine the operator and jurisdiction, controller and processor roles, data request and lawful process handling, applicable adult eligibility and child-safety obligations, reporter protection, emergency escalation, appeal, accessibility and data-retention obligations. A declaration during onboarding has limited assurance. These draft terms require qualified review.

## Vulnerability disclosure

Share vulnerabilities privately with the owner through a channel you already trust. Include the affected version or source revision, the impact and enough detail to reproduce the issue safely with accounts and data you control. Exclude unrelated credentials and user data. Give the maintainer time to investigate before disclosing details. Before publication, the owner needs to set a monitored private reporting address, publish it in this policy and configure `/.well-known/security.txt`.
