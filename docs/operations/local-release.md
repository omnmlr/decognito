# Local builds and operator safeguards

Start with the [local setup](../../README.md#run-locally). For an actual
hosted rehearsal, follow the separate [single-host runbook](single-host.md).
Do not publish a development server or synthetic database.

## Upgrade a local database

Schema version 4 reserved `nobody` and the variants covered by the shared username rules. The version 5 migration preserves that reservation and keeps prior posts and replies named. It does not create a shared account. The separate [anonymous publishing routes and composer controls](../product.md#anonymous-publishing) are disabled by default. Before upgrading a version 1, 2 or 3 database, stop the service and run `node scripts/check-usernames.ts /path/to/database.sqlite` locally. This read-only check lists incompatible **active** names. Keep its output private.

If the check finds a conflict, keep the service offline for operator review. Startup reports only a count; it does not rename, retire or reassign anyone. On failure the migration leaves logical rows, schema and version unchanged, although SQLite may initialize WAL bookkeeping when opening the file. A successful upgrade preserves retired handles and historical reserved terms.

## Launch a built application on loopback

Use `npm run build && npm start` to run the built application on loopback. Use `.env.example` as a reference for shell environment variables. To load a file directly, run `node --env-file=.env server/index.ts` after building. For a small local database, the [operator capture command](online-capture.md) uses SQLite’s Online Backup API to create a private, unpromoted candidate. Do not copy the main file from a running WAL database; a backup is sensitive and is not authority to restore it.

Before creating or migrating the database, the launcher checks the configured port and origin, the optional offline password blocklist, and (outside development) that `dist/index.html` is readable and nonempty. `PORT=0` requests an ephemeral port. It binds the requested TCP address once before opening SQLite, and attaches the HTTP handler only after database initialization succeeds. A refused prerequisite or occupied address leaves the database untouched. A failed database initialization closes the listener without announcing readiness; opening SQLite can still create files or initialize WAL bookkeeping. This is not a release artifact integrity check or a guarantee that storage will remain healthy after startup. To compare a staged frontend package against a fresh local Vite build, use the [optional build-machine package check](release-assets.md).

Once the packaged server is ready, `SIGTERM` or `SIGINT` stops new TCP connections and stops admitting new HTTP requests. It waits for both connection closure and in-flight handlers before closing SQLite once. Logs distinguish a clean stop from a timeout and do not identify requests. A ten-second timer starts when the signal handler runs. If work is still pending when that timer fires, the process exits nonzero without closing SQLite in live application code. The OS releases descriptors; reopening SQLite is normal crash recovery, not a graceful stop or a backup. Repeated signals do not extend or shorten the grace period. Configure any future supervisor with a longer stop allowance. Synchronous work can delay signal/timer dispatch; `SIGKILL`, power loss and external proxy draining are outside this guarantee. This covers the current single-process HTTP server, not future detached background jobs or messaging.

## Verify a development or release candidate

```sh
npm run lint
npm run check
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

Use `npm run format` to apply formatting locally. Set
`PLAYWRIGHT_CHROMIUM_PATH` to use an already installed Chromium binary.
Browser tests start a separate app with disposable in-memory SQLite.
The local benchmark scripts in `scripts/` measure password hashing
and representative public queries. They are not hosted capacity guarantees.
