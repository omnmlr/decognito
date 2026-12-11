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

To check a version-one or version-two database before upgrading, run `node scripts/check-usernames.ts /path/to/database.sqlite` privately. It opens the database read-only and lists incompatible active names. Migration stops before changing such a database. Retired reservations are preserved.

For a development walkthrough with clearly labeled fictional sample discussions, use a separate preview database and open `/discussions`. Keep preview databases out of production.

```sh
npm run seed
DECOGNITO_DB=.data/preview.sqlite npm run dev
```

Use `npm run build && npm start` to run the built application on loopback. Use `.env.example` as a reference for shell environment variables. To load a file directly, run `node --env-file=.env server/index.ts` after building. Back up a running SQLite database through its backup API or take a filesystem snapshot that includes the WAL. Treat backups and their retention as sensitive operational configuration.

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

- [Product and architecture](docs/product.md)
- [Security decisions and release checks](docs/security.md)
- [Privacy, community principles and terms draft](docs/policies.md)
- [Versioned API contract](docs/openapi.yaml)
- [Brand assets and usage](public/brand/README.md)
- [Production frontend review and screenshots](docs/frontend-review/README.md)

Source is licensed under [AGPL-3.0-only](LICENSE). The official Decognito name and Cog artwork are addressed separately in the branding policy.
