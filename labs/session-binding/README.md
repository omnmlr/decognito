# Decognito session-binding fixture

Private test driver, not a production sign-in or messaging service. No new app routes, DB tables or runtime dependencies. All writes are synthetic and the in-memory Decognito database is closed at teardown.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test labs/session-binding/gate.test.mjs
```

The fixture binds loopback and creates two unrelated test accounts through the actual API, signs out their registration sessions, then signs in independently using distinct generated passwords. A trusted fixture fixes each account ID and current session ID to a specific expected Matrix homeserver/user/device. It never infers that mapping from a username, client input, or a first sighting of a Matrix ID.

Call the returned gate directly around each authorized test operation. It checks current Decognito `/me` and `/me/sessions`, asks the isolated Matrix browser to obtain fresh official `/account/whoami` data, then rechecks the Decognito session before invoking the operation. Pass the Matrix origin to the browser hook, not cookies; no bearer, message or secret belongs in test output. Node keeps separate synthetic app cookies; Matrix keeps its own bearer and device store. The two services use different loopback hostnames because cookies are not isolated by port.

The unit harness uses a **synthetic Matrix whoami result**, not a server, encrypted delivery or device trust. It checks matching accounts, swapped accounts, same user with a different fresh session, wrong or missing Matrix identity/device, Matrix unavailable, logout and remote session revocation. The Matrix SDK must separately authenticate and verify the peer device before sending. A valid binding cannot authorize a new/unverified device or history recovery.

The gate is not a production authorization broker. An in-flight operation can outlive its precondition, a Matrix bearer may survive Decognito logout, and erasing a session cannot retract private history. A production choice needs independently reviewed cross-system revocation and race handling, pseudonymous enrollment, device verification and recovery. Public registration and real DMs stay off.

References: [Decognito session validation](../../server/auth.ts), [Matrix whoami](https://spec.matrix.org/v1.19/client-server-api/#get_matrixclientv3accountwhoami), [Matrix authentication discovery](https://spec.matrix.org/v1.19/client-server-api/#authentication-api-discovery), [cookie port isolation](https://www.rfc-editor.org/rfc/rfc6265#section-8.5).

## Combined browser replay (private, opt-in)

Set up the pinned Python/Synapse environment, Chromium and locked JS dependencies in [the Matrix lab](../matrix-two-identity/README.md). Keep the app's root Node dependencies installed as well. Run from `labs/matrix-two-identity`:

```sh
DECOGNITO_APP_BINDING=1 node src/run.mjs
DECOGNITO_APP_BINDING=1 node src/run.mjs --decline
```

If using a verified Python environment or installed Chromium at a nondefault path, pass `SYNAPSE_PYTHON` and `CHROMIUM_BIN` as described there. Both runs create fresh synthetic accounts, enable neither public registration nor federation on the homeserver, use an isolated in-memory app DB and dispose of local servers. The application identity fixture uses its normal registration and login paths on loopback only. The Node controller holds the two separate app cookie contexts. The Matrix SDK runs in separate Chromium contexts; the bearer stays there. This does not authenticate a physical human.

The accept run gates each outgoing SDK send by three things: the current Decognito session, a fresh official Matrix account/device check and the SDK's completed normal peer-device verification. The refusal run must not send room message content. Each run checks that no app session cookie appeared in intercepted Matrix requests and no Authorization header appeared in requests to the Decognito fixture. Verify each explicit Matrix logout invalidates its old bearer separately. An immediate Decognito logout does **not** remotely invalidate Matrix tokens; this test deliberately measures that split. Race-free service-wide revocation, device enrollment, delivering across actual devices, long-term custody, multi-tab and selective restore are outside scope.

See [redacted combined evidence](evidence/combined.json). It contains outcomes, counts and software versions only; no account, session, device, room or event IDs, secret, transcript or database.
