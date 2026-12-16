# Recover one quarantined private device offline

Use this only on the service machine for the pinned, dedicated Synapse preview
relay. A quarantine means Decognito could not confirm the result of one
issuance. Do not manually mark that generation available or retry its login.

1. Stop Decognito and disable automatic restart until this maintenance is over.
   Stop **every** process that can issue devices through this dedicated Synapse
   appservice, then fully stop and restart the sole Synapse process. Bring up
   only its private loopback listener. If you cannot account for all relay
   processes or other holders of the appservice credential, do not proceed.
2. Run the following as the service account, with the same existing private
   sidecar and relay settings used by the preview. Keep the credential in its
   private file. The list is local and contains opaque generation IDs only;
   select the positively identified exact original generation, never guess
   from list order or clear all entries.
3. The second command’s flag attests that step 1 is complete. It is not an
   automated process-state or restart check.

```sh
node --no-use-env-proxy scripts/recover-private-device.ts --list-unknown
node --no-use-env-proxy scripts/recover-private-device.ts --after-fenced-relay-restart GENERATION
```

Under an exclusive sidecar writer transaction, the command uses the existing
namespace-scoped appservice credential, not a Synapse administrator token. It
sends the exact opaque user and device to Synapse's
[device deletion endpoint](https://github.com/element-hq/synapse/blob/v1.167.0/synapse/rest/client/devices.py).
Only a successful provider response leaves a durable **revoked** disposition.
A timeout, a 404, a database lock or any other unresolved outcome leaves the
quarantine in place. A provider-confirmed delete can be repeated if the command
was interrupted before recording it, but only after re-establishing the full
maintenance fence. If identities or sidecar/relay provenance are unclear, leave
the hold in place. Do not edit SQLite by hand.

Successful cleanup does not revive or resume the old device. Ordinary setup can
issue a new generation after the reviewed environment is restarted; new device
verification is required. This tool does not settle unknown room creation or
claim deletion of historical provider, backup, browser or recipient metadata.

If initial Synapse account registration itself was uncertain, deleting its
exact device does not settle the provider account record or guarantee a new
enrollment. Leave that account unresolved until its provenance is confirmed.
