# Decognito

Decognito is a text-only public discussion platform built around independent, pseudonymous identities. Private messaging is part of the product design and is currently disabled pending cryptographic and operational validation. This repository contains a functioning local foundation, not a public-release build.

## Run locally

Use Node.js 24.22 or later in the Node 24 line and npm. No accounts with external services are needed.

```sh
npm ci --ignore-scripts
npm run dev
```

Open `http://localhost:3000`. The development process starts Vite on port 3000 and a Hono API on port 3101. The database migrates automatically on first open and defaults to `.data/decognito.sqlite`.

New accounts can be created only when the configured HTTP(S) origin uses `localhost`, `127.0.0.1` or `[::1]`. Other origins refuse registration; existing accounts can still sign in. This is an application-level gate, not network isolation. Keep the preview on loopback and do not publish it through a proxy or tunnel.

Schema version 4 reserved `nobody` and the variants covered by the shared username rules. The version 5 migration preserves that reservation and keeps prior posts and replies named. It does not create a shared account. The [anonymous publishing preview](docs/product.md#anonymous-publishing-opt-in-loopback-only), including its separate API and composer controls, is disabled by default and available only for explicit loopback testing. Before upgrading a version 1, 2 or 3 database, stop the service and run `node scripts/check-usernames.ts /path/to/database.sqlite` locally. This read-only check lists incompatible **active** names. Keep its output private.

If the check finds a conflict, keep the service offline for operator review. Startup reports only a count; it does not rename, retire or reassign anyone. On failure the migration leaves logical rows, schema and version unchanged, although SQLite may initialize WAL bookkeeping when opening the file. A successful upgrade preserves retired handles and historical reserved terms.

For a development walkthrough with clearly labeled fictional sample discussions, use a separate preview database and open `/discussions`. Keep preview databases out of production.

```sh
npm run seed
DECOGNITO_DB=.data/preview.sqlite npm run dev
```

Use `npm run build && npm start` to run the built application on loopback. Use `.env.example` as a reference for shell environment variables. To load a file directly, run `node --env-file=.env server/index.ts` after building. For a small local database, the [operator capture command](docs/operations/online-capture.md) uses SQLite’s Online Backup API to create a private, unpromoted candidate. Do not copy the main file from a running WAL database; a backup is sensitive and is not authority to restore it.

Before creating or migrating the database, the launcher checks the configured port and origin, the optional offline password blocklist, and (outside development) that `dist/index.html` is readable and nonempty. `PORT=0` requests an ephemeral port. It binds the requested TCP address once before opening SQLite, and attaches the HTTP handler only after database initialization succeeds. A refused prerequisite or occupied address leaves the database untouched. A failed database initialization closes the listener without announcing readiness; opening SQLite can still create files or initialize WAL bookkeeping. This is not a release artifact integrity check or a guarantee that storage will remain healthy after startup. To compare a staged frontend package against a fresh local Vite build, use the [optional build-machine package check](docs/operations/release-assets.md).

Once the packaged server is ready, `SIGTERM` or `SIGINT` stops new TCP connections and stops admitting new HTTP requests. It waits for both connection closure and in-flight handlers before closing SQLite once. Logs distinguish a clean stop from a timeout and do not identify requests. A ten-second timer starts when the signal handler runs. If work is still pending when that timer fires, the process exits nonzero without closing SQLite in live application code. The OS releases descriptors; reopening SQLite is normal crash recovery, not a graceful stop or a backup. Repeated signals do not extend or shorten the grace period. Configure any future supervisor with a longer stop allowance. Synchronous work can delay signal/timer dispatch; `SIGKILL`, power loss and external proxy draining are outside this guarantee. This covers the current single-process HTTP server, not future detached background jobs or messaging.

## Verify

```sh
npm run format
npm run lint
npm run check
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

Set `PLAYWRIGHT_CHROMIUM_PATH` to use an installed Chromium binary. Browser tests launch a separate application with an in-memory database. Scripts in `scripts/` include reproducible, local benchmarks for the password KDF and representative public queries.

- [December 12 backend continuation and private rehearsal](docs/handoffs/2026-12-12-backend.md)
- [December 11 engineering checkpoint and test handoff](docs/handoffs/2026-12-11-checkpoint.md)
- [Product and architecture](docs/product.md)
- [Security decisions and release checks](docs/security.md)
- [Privacy, community principles and terms draft](docs/policies.md)
- [Versioned API contract](docs/openapi.yaml)
- [Brand assets and usage](public/brand/README.md)
- [Production frontend review and screenshots](docs/frontend-review/README.md)

Source is licensed under [AGPL-3.0-only](LICENSE). The official Decognito name and Cog artwork are addressed separately in the branding policy.
