# Blueprint

A reusable full-stack starter kit for consistent engineering, testing, deployment, and agent-assisted development.

See the [current bootstrap status](docs/architecture.md#current-state-and-intended-stack) for implemented capabilities.

Start with [AGENTS.md](AGENTS.md) for contributor guidance and the documentation index. The [architecture](docs/architecture.md) records the intended stack and open decisions; the [development workflow](docs/development-workflow.md) describes the bootstrap sequence.

## Run the starter

Use Node **24.22.2** from `.nvmrc` and Yarn **4.18.1** from `package.json`. With nvm, run `nvm install` and `nvm use` from the repository root. If Corepack is missing or on a different version, install the pinned provisioning tool with `npm install --global corepack@0.36.0`.

```sh
corepack enable yarn
corepack install
node --version
yarn --version
yarn install --immutable
test -e .env || cp .env.example .env
yarn db:generate
yarn dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Development loads the local `.env`, with process environment values taking precedence. The shell accepts the placeholder database URL and starts without contacting PostgreSQL.

Set `DATABASE_URL` to a PostgreSQL URL with a host and database name and `APP_ORIGIN` to the trusted public HTTP(S) origin. Update the origin if you change the development URL. `HOST` defaults to `127.0.0.1` in development and `0.0.0.0` in production. `PORT` defaults to `3000` and `LOG_LEVEL` to `info`. Set `EXAMPLE_NOTES_ENABLED` to `true` or `false` to override its mode default of enabled in development and disabled in production.

Express proxy trust is off by default. If a deployment needs forwarded headers, configure Express to trust only the known proxy addresses or subnets. Require that proxy to overwrite client-supplied forwarding headers and restrict direct access to the application listener. Set `APP_ORIGIN` explicitly to the public origin.

## Local PostgreSQL

Use native PostgreSQL **18.6**. Create a local development database owned by a dedicated login role with permission to create objects in its `public` schema. Use a role without administrative privileges or other role memberships. Set `DATABASE_URL` and `DB_DEVELOPMENT_TARGET` in the local `.env` to match the provisioned target. The target format is `127.0.0.1:<port>/<database>/<role>`. Guarded commands require the literal loopback address, explicit port, URL-encoded password and lowercase database and role identifiers. They reject URL query options.

Review the SQL under `prisma/migrations/` before applying it to your local development database. Seeding is optional and repeatable.

```sh
yarn db:migrate:deploy --target=development
yarn db:seed --target=development
```

To generate migration SQL from a schema change, configure `DB_SHADOW_TARGET` and `SHADOW_DATABASE_URL` for a fresh disposable PostgreSQL 18.6 database and role. The shadow login must own that database and have no access to other databases on its server. Prisma recreates shadow schema objects while drafting a migration.

Run `yarn db:migrate:dev --target=development --name <name>` only when you are ready for Prisma to apply any existing pending migrations to the selected development database. Review those migrations before running the command. Prisma leaves the newly generated draft unapplied. Review its SQL and deliberately apply it with the deploy command. The wrapper supplies Prisma's `--create-only` option and closes standard input so it cannot accept a reset prompt. Guarded Prisma commands use the local CLI and report completion or failure without displaying connection diagnostics.

Prisma reads the local `.env` for CLI commands with injected values taking precedence. Client generation requires no database URL or live database. Application startup opens no database connection and performs no migrations or seeding.

## Check and run the build

```sh
yarn audit:dependencies
yarn typecheck
yarn lint
yarn format:check
yarn test
yarn build
yarn playwright install chromium
yarn test:e2e:shell
```

The build runs without application environment values. `yarn test:e2e:shell` starts the built shell on loopback port 4173 with an inert database URL placeholder.

For the full Chromium suite, also provision a separate, empty disposable PostgreSQL 18.6 database and restricted login using the test isolation rules below. Apply the reviewed migrations to that database through the guarded test deploy command with its target supplied as `DB_TEST_TARGET` and its URL as `TEST_DATABASE_URL` for that invocation. Then inject the browser database identity as `DB_BROWSER_TARGET`, its connection as `BROWSER_DATABASE_URL`, and the distinct `DB_DEVELOPMENT_TARGET` into `yarn test:e2e`. If supplied, the integration `DB_TEST_TARGET` and shadow `DB_SHADOW_TARGET` must also be distinct. The test helper verifies the target before serving the notes app on loopback port 4174. Use the paired Chromium installed by the project command above.

Build first, then run `yarn test:integration` with an explicit `TEST_DATABASE_URL`, `DB_TEST_TARGET`, and the distinct `DB_DEVELOPMENT_TARGET` injected into the test environment. Provision a fresh database per suite run on a disposable PostgreSQL 18.6 cluster. Its dedicated login must own the test database, have permission to create in `public`, have no elevated privileges or role memberships, and be unable to connect to any other database on that server. On the disposable cluster, remove the default `PUBLIC` connect grants for other databases, including `postgres` and `template1`. The suite verifies target isolation, uses only that database, cleans up its fixture rows, and leaves the applied migration for inspection. Supply a fresh disposable database for each rerun.

To start the build yourself, inject configuration into the process environment and run `yarn start` from the repository root. The production command reads the Router build and browser assets from `build/` and uses only the injected environment. For a local smoke test, use these placeholder values.

```sh
HOST=127.0.0.1 APP_ORIGIN=http://127.0.0.1:3000 \
  DATABASE_URL=postgresql://example_user:example_password@127.0.0.1:5432/blueprint \
  yarn start
```
