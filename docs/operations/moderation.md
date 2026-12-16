# Operate the moderation console

The beta console uses **one separate operator credential**, not a Decognito
username, ordinary account cookie, OAuth session or private messaging key.
The service never provides an administrator a way to decrypt conversations.
For a hosted beta, use only the verified HTTPS origin and keep the console
closed until the operator has provisioned the credential privately.

## Provision or rotate the operator

In a trusted private terminal, generate an independent 32-byte random
credential. Do not run this in recorded terminals, public CI or chat.

```sh
node --input-type=module -e 'import {createHash, randomBytes} from "node:crypto"; const secret = randomBytes(32).toString("base64url"); console.log("Save privately:", secret); console.log("Configure server digest:", createHash("sha256").update(secret).digest("hex"));'
```

1. Save the first value in the operator's own password manager or private
   recovery record. Do not share it or paste it into a URL, command argument,
   repository, case note or deployment variable.
2. Set only the second value as `DECOGNITO_MODERATION_SECRET_SHA256` in
   the server-side configuration. The digest should also stay private.
   Restart the service. Removing the variable disables administrative API
   routes. A malformed digest stops a configured service at startup.
3. Visit the console at `/admin` on the verified origin. Enter the original
   credential. Use a trusted device. Sign out when finished.
4. To recover a lost credential, generate a different value and replace its
   digest through the same host owner channel. A restart revokes all admin
   sessions. This does not change ordinary users' passwords or sessions.

An operator session is a separate 15-minute `HttpOnly`, `SameSite=Strict`
cookie, and `Secure` on HTTPS. A new operator login revokes the old session.
The original credential is required again to change a moderation decision or
registration state. The random credential is not multifactor authentication;
enable MFA independently on the infrastructure account and use tightly scoped
host access. The local-only HTTP path is for rehearsal, not deployment. Keep
the single active server configuration under operator control; this session
is process-local and does not survive restarts.

## Review and act

- Open pending reports, check the reported discussion and assess its context.
  Report text is private; its author is not shown by the console. Anonymous
  public bylines stay anonymous in this view. Do not copy report text into
  public notes. A report by itself does not remove a discussion.
- Dismiss a report or remove its entire discussion, with a short reason.
  Removal hides the thread and its replies from ordinary reads, search and
  interactions. It keeps content in restricted storage while the decision is
  reversible, unless the author independently deletes it. Use Reopen or,
  if the report has been deleted, restore the discussion via recent history.
- Restrict public participation by the named author of a reported discussion
  when needed. This blocks posts, replies, votes, reactions, new friend
  additions and public-bio edits; it does not lock the person out of their
  account settings, existing public reads, blocks, reports, or deletion.
  Reinstatement returns public write access. The console does not resolve an
  anonymous discussion to a named account for this action.
- Record concise reasons, without secrets, report quotes, personal data or
  identities that are not already public. The latest audit events show
  operational decisions, not browsing activity. The console reads no
  passwords, private keys or ordinary user session tokens.
- When reviewing an appeal that reaches the verified operator channel,
  compare the original reason and current discussion against the applicable
  community rules. Reopen, restore or reinstate if the decision should change.
  This console does not provide an inbound appeals inbox; publish an actual
  appeal contact only after the operator chooses and verifies it.
- Pause or resume new registrations through the console when needed. Resume
  only reopens an already enabled public beta; it cannot override the host's
  registration flag. The aggregate status is not a filesystem-capacity meter:
  logical SQLite bytes omit the journal and infrastructure overhead. Monitor
  the actual disk and resource limits in the host dashboard.

People can report a public discussion, an individual public reply, or a
public profile they can see. Individual reply and profile cases can be
reviewed, dismissed, or reopened. The console shows the current public
reply or biography, not a preserved copy of content that the author
later deletes. An anonymous reply never reveals its author. When a reply
or account has a named public byline, the operator can also restrict its
account through the report. Individual reply removal is not available
from these review-only cases; whole discussions still use the reversible
removal flow above. Private-message abuse evidence is not routed to the
console. Nothing guarantees that prior copies of a removed public post
can be recalled. For backup and recovery, use the existing
[SQLite capture](online-capture.md) and [restore review](restore-preflight.md)
procedures; these are not permission to publish a database or its logs.
