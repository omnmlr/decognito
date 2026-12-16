# Run a single-host Decognito beta

This operator recipe co-serves the built Svelte application and its Hono API
over one HTTPS origin. Caddy is the only Internet-facing process. Node listens
on `127.0.0.1:3000`; one non-root process owns the SQLite writer on a persistent
local disk. This does not provision a host, qualify AWS Amplify for the
competition, or authorize public registration. Public activation requires a
separate hosted rehearsal and the release checks below.

## Choose a host

Use an authorized, dedicated Linux host with systemd credentials support,
a supported Caddy 2 release, and Node 24.22+ (v24) with working `node:sqlite`
and FTS5. Confirm `/usr/bin/node` is that binary; adapt the unit to an
operator-reviewed absolute executable path if necessary. Verify storage
survives a process restart and host reboot; use a local WAL-compatible durable
filesystem, not ephemeral, network, or shared multi-writer storage. Keep
backups on a separately authorized private destination. Confirm the host,
bandwidth, disk, backups and TLS/DNS arrangement do not activate paid resources.

For the public profile, use an existing authorized DNS name or a suitable
host-provided DNS name whose TLS challenges and renewal you can control. Do
not order a domain. The public example deliberately uses a non-resolving
placeholder. On this topology there is no CDN, second proxy, forwarded client
identity, or application cache. Do not expose Node port 3000. The host must
not have untrusted users or co-tenants that can access service credentials.

## Build and stage one release

From a clean, reviewed checkout at an exact commit, use the [existing
asset verification](release-assets.md) before installing runtime-only
dependencies. Test in the full build tree, then stage `dist`, `server`,
`src` (shared contracts), `scripts` (operator tooling), the package and lock
files, and runtime `node_modules` together. Include `LICENSE` and preserve
the existing notices. Use `npm ci --omit=dev --ignore-scripts` in the staged
copy, not on the running release; this requires approved registry access
or a verified dependency cache. Do not copy a developer's databases,
environment, browser state, synthetic accounts, or private files. Do not run
`npm run seed` on the host.

Install the resulting tree under `/opt/decognito/releases/<commit>`.
Make its contents root-owned and not writable by either service. Create a
dedicated system user and group named `decognito` without login access.
`/opt/decognito/current` points at the reviewed tree. Keep SQLite out of
this versioned tree: systemd creates owner-private `/var/lib/decognito`.
Use an exclusive deployment lock or a single authorized operator; do not
launch another writer with `npm start`, a replica, or a second service
against that directory.

## Install the private rehearsal profile first

1. Use a disposable host or durable rehearsal volume that must never be
   promoted into the public database. Install
   [decognito.service](../../deploy/single-host/decognito.service) under
   `/etc/systemd/system`. Install
   [caddy-credentials.conf](../../deploy/single-host/caddy-credentials.conf)
   as a drop-in for the dedicated distro `caddy.service`. Install
   [application.env.example](../../deploy/single-host/application.env.example)
   as `/etc/decognito/application.env`, owned by root and mode 0600.
   On a conventional packaged Caddy host, the rehearsal file becomes
   `/etc/caddy/Caddyfile`. Do not replace an unrelated Caddy service's
   configuration.

2. In an existing root-only, mode 0700 `/etc/decognito`, create the transport
   secret **once** without printing it. An existing file causes refusal:

   ```sh
   sudo /usr/bin/node --input-type=module -e 'import {randomBytes} from "node:crypto"; import {writeFileSync} from "node:fs"; writeFileSync("/etc/decognito/proxy-token", randomBytes(32).toString("base64url"), {flag:"wx",mode:0o600});'
   ```

   Both processes get private systemd credential copies. Caddy reads its
   copy at request time, sets the trusted transport headers itself, and
   does not expose them to clients. Node must require its matching secret
   and a loopback peer on the API path. This recipe **requires** the
   authenticated-proxy implementation; do not use a standalone template
   with an older binary. Use systemd's standard credential mounts for
   these exact named units. Inspect config only with runtime placeholders
   intact; never print credential files, unit environments, request
   headers, proxy access logs or adapted config with a substituted secret.

3. Validate before starting. Use
   `systemd-analyze verify /etc/systemd/system/decognito.service` and
   `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`.
   The rehearsal profile is [loopback only](../../deploy/single-host/Caddyfile.rehearsal),
   with no public CA, no automatic trust installation and no Caddy admin
   listener. Then run `systemctl daemon-reload`,
   `systemctl start decognito`, and `systemctl restart caddy`.
   Do not enable boot activation until the operator has validated host and
   storage recovery. Use restart rather than Caddy reload because this
   dedicated config disables its admin API.

4. Open an approved SSH tunnel to the rehearsal listener, binding only
   locally (for example `ssh -N -L 127.0.0.1:3443:127.0.0.1:3443 HOST`).
   Fetch only the rehearsal CA's **public** root certificate through the
   authorized administrative connection, verify its fingerprint, and trust
   it in an isolated profile or with curl's `--cacert`; never copy CA
   private keys or disable certificate verification. Resolve
   `decognito-rehearsal.test` to the tunnel loopback from that client. For
   a status smoke check:

   ```sh
   curl --silent --show-error --fail-with-body --cacert ./rehearsal-root.crt \
     --resolve decognito-rehearsal.test:3443:127.0.0.1 \
     -i https://decognito-rehearsal.test:3443/api/v1/status
   ```

## Hosted acceptance before opening the beta

- Verify HTTPS and exact write Origin, secure host-only session cookies,
  no-store API/shell, CSP and asset caching. Confirm the public-web firewall
  never accepts port 3000, and an API call with no authenticated proxy is
  denied on the host. On an authorized direct TLS client, verify that
  app writes use the independently observed client address and the proxy's
  own transport headers rather than values the caller supplied. This
  topology does not qualify a CDN, Amplify or another proxy. An SSH tunnel
  can collapse addresses into one rate bucket; don't change the KDF or
  limits to get around that. Test representative rate budgets without real
  data before public registration.
- Rehearse the actual registration controls and secure moderation account
  on a disposable dataset. Exercise registration, login/logout, posts,
  replies, anonymous byline/privacy where enabled, report → review →
  resolution and account deletion. Repeat protected paths as a guest and a
  non-admin. Validate only the genuine enabled features. Leave private
  messaging unavailable unless separately qualified in the integrated app.
- Retain a synthetic account/content through an ordinary service restart;
  verify shutdown logs show a clean drain and confirm storage survives host
  reboot separately. Test reserve capacity and authorized alerting without
  private request content, and exercise [online capture](online-capture.md)
  and [offline restore preflight](restore-preflight.md) on this release's
  actual schema. A tool refusing a new schema is a backup blocker, not a
  successful rehearsal.
- Configure only coarse health, disk and utilization alerts, not activity
  tracking. No Caddy access logger is enabled; HTTP request access/error
  log namespaces are excluded in these templates. Check the effective host,
  upstream provider and collector settings too. Avoid debug logging; keep
  service access and any journal retention bounded and private.

After the owner authorizes the accepted public configuration, start with
a fresh owner-private database; keep the rehearsal volume isolated. Match
`DECOGNITO_ORIGIN` exactly to the approved hostname in the
[public template](../../deploy/single-host/Caddyfile.public.example), and
configure the firewall for Caddy's intended public HTTP(S) ports only.
Open registration in this order so a restart cannot open it prematurely:

1. Start on the fresh, access-restricted volume with
   `DECOGNITO_BETA_REGISTRATION` unset or `0`. Provision the separate
   administrator as described in [the moderation runbook](moderation.md).
   Sign in at `/admin`, select **Pause registration**, and confirm the
   dashboard shows it paused. This setting is saved in the database even
   while the process flag is off.
2. If public signup is approved, set `DECOGNITO_BETA_REGISTRATION=1`
   and restart on that same volume. Sign in to `/admin` again and confirm
   the pause is still set. From a separate ordinary client, confirm
   `GET /api/v1/status` on the intended HTTPS origin returns
   `registrationOpen: false`. If either check fails, keep access
   restricted and return the flag to off before investigating.
3. Only after the hosted HTTPS, moderation, privacy and recovery checks
   pass, remove the rehearsal access restriction as approved and use
   **Reopen registration** in `/admin`. Check that the public URL works
   and `/api/v1/status` now returns `registrationOpen: true` from a
   separate ordinary client. No synthetic accounts, reports, content or
   preflight credentials should be public. If signup is not approved,
   leave the process flag off and registration paused.

## Updates, incidents, and rollback

Close registration and fence incoming writes before schema changes. Capture
the old release's database using its reviewed [SQLite capture
procedure](online-capture.md) before restarting; never copy just the live
database file or mix WAL files. Stop the service and confirm the process
and listener are gone before switching the `current` link atomically on
the same disk. The Node service handles SIGTERM and drains pending writes;
do not routinely kill it. Start exactly one writer, verify status and
release assets, and only then restore traffic. Never attempt a dry-run
migration by opening production SQLite with a second application process.

For code-only rollback, stop and drain, switch to a previously reviewed
release confirmed compatible with the **current** database, start exactly
one writer, and retest. For an incompatible or ambiguous database, keep the
service closed. Do not substitute an older snapshot that might resurrect
sessions, deleted accounts or revoked access. The present restore tools
cannot promote data without the [independent recovery authority and promotion
fence](restore-preflight.md#before-any-real-restoration). Agree on backup and
recovery controls for the hosted beta before opening it.

If the transport credential must rotate, take the app and proxy offline
and update the root-only source before restarting both; old systemd
credential copies persist until their units restart. Verify all old direct
requests remain denied and new authorized HTTPS requests work, without
logging either value. Temporarily closing registration or withdrawing
public listener access are the immediate reversible incident controls.

## December 16 integration rehearsal

A disposable Caddy 2.11.9 listener and the built Node/Hono release served
the private beta over HTTPS on loopback. The test verified the local CA
(rather than disabling verification), checked HSTS and no-store, and used
one authenticated proxy hop. Two synthetic accounts signed up with Secure,
HttpOnly cookies. A repeat anonymous submission recovered the same post;
the guest response did not identify its author. An ordinary account could
not read moderator reports. The operator reviewed and removed a reported
discussion and paused registration. After the application restarted with
the deployment's registration flag still on, the pause and removal
remained; the separate operator session did not. No test credentials,
proxy credential or report text were found in the two service logs reviewed.

This was a local TLS run, not a public deployment or installed systemd test.
External routing, firewall rules, durable host storage, real backup policy,
approved operator access, and no-charge hosting remain separate gates.

The v9 follow-up repeated the sensitive path on the same controlled HTTPS
setup. It verified standalone reply and profile reporting, denied ordinary
access to the queue, and captured an online, unpromoted SQLite snapshot.
The snapshot passed consistency checks and contained the expected report,
registration pause and removal state. This was synthetic loopback evidence;
an off-host backup and recoverable hosted instance have not been proven.

For Decognito's own beta, only infrastructure with no automatic charges may
be considered. An eligible, standard non-upgraded
[OCI Always Free tenancy](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
could run this single-host configuration with an eligible persistent block
volume. Neither capacity nor uptime has been verified. Oracle can reclaim
idle instances. Test Node 24 and the native capabilities on the chosen
architecture, back up outside the tenancy, and do not artificially load
an idle machine to avoid reclamation. An existing approved always-on host
is an alternative only if it has durable storage, safe public HTTPS and
no new charges. This is a feasibility path, not a provisioned service.
