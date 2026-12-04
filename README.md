# Blueprint

A reusable full-stack starter kit for consistent engineering, testing, deployment, and agent-assisted development.

See the [current bootstrap status](docs/architecture.md#current-state-and-intended-stack) for implemented capabilities.

Start with [AGENTS.md](AGENTS.md) for contributor guidance and the documentation index. The [architecture](docs/architecture.md) records the intended stack and open decisions; the [development workflow](docs/development-workflow.md) describes the bootstrap sequence.

## Run the starter

Use Node **24.22.2** from `.nvmrc`, Yarn **4.18.1** from `package.json`, and the configured Yarn `node-modules` linker. If Corepack is missing or on a different version, install **0.36.0** with `npm install --global corepack@0.36.0`. The manifest and lockfile pin the application and development dependencies, including Prisma **7.10.1** and Playwright **1.65.0**.

From the repository root, select Node with `nvm install` and `nvm use` if you use nvm, then run:

```sh
corepack enable yarn
corepack install
node --version
corepack --version
yarn --version
yarn install --immutable
yarn db:generate
test -e .env || cp .env.example .env
yarn dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). With the placeholder database URL, the home page and `/healthz` work before you configure PostgreSQL. `/readyz` returns 503 until it can query the database. Client generation and builds work from a clean checkout without a `.env`, database URL, or live PostgreSQL server.

`yarn dev` formats logs for local reading with `pino-pretty`. `yarn start` emits structured JSON. Both commands honor `LOG_LEVEL`.

**Enabled notes allow unauthenticated public reads and writes.** Anyone can list, add, or delete notes. Use synthetic text. Development enables the example by default. Production disables it by default and rejects direct reads and mutations while it is off. Set `EXAMPLE_NOTES_ENABLED=true` or `false` to override the mode default. Shipping the application requires a separately planned, implemented, and independently verified authentication feature. [Application shipping gate](docs/development-workflow.md#application-shipping-gate)

### Configure native PostgreSQL

Use native PostgreSQL **18.6**. The guarded commands verify that the connected server reports `180006`. A package for the 18 series can install a newer patch, so check the exact version before provisioning. If a native package for 18.6 is unavailable, download the official 18.6 source archive, verify it against the published SHA-256, and follow the PostgreSQL 18 build instructions with a version-specific installation prefix. Put that installation’s `bin` directory first on `PATH` and check `postgres --version` and `psql --version`. [PostgreSQL 18.6 source and checksums](https://ftp.postgresql.org/pub/source/v18.6/) · [PostgreSQL 18 source build](https://www.postgresql.org/docs/18/install-make.html)

Use an isolated local PostgreSQL cluster with a loopback TCP listener, password authentication on TCP, and a private administration socket. For example, with port 5432 available:

```sh
pg_local="$(mktemp -d /tmp/blueprint-pg.XXXXXX)"
mkdir -m 700 "$pg_local/socket"
initdb -D "$pg_local/data" -U blueprint_admin \
  --auth-local=trust --auth-host=scram-sha-256 --locale=C -E UTF8
pg_ctl -D "$pg_local/data" -l "$pg_local/postgres.log" \
  -o "-h 127.0.0.1 -p 5432 -k '$pg_local/socket' -c unix_socket_permissions=0700" -w start
psql -X -h "$pg_local/socket" -p 5432 -U blueprint_admin -d postgres
```

In that private `psql` session, confirm `SHOW server_version_num;` returns `180006`. The development and shadow logins own separate databases. The shadow login must be unable to connect to any other database on the server. The shadow database must deny CONNECT to PUBLIC and other ordinary logins. These grants are for the dedicated cluster above.

```sql
CREATE ROLE example_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE blueprint_shadow_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE blueprint OWNER example_user;
CREATE DATABASE blueprint_shadow OWNER blueprint_shadow_user;
REVOKE CONNECT ON DATABASE postgres, template0, template1, blueprint, blueprint_shadow FROM PUBLIC;
```

Use the interactive `\password example_user` and `\password blueprint_shadow_user` commands to set distinct local passwords. The database owners can create objects in their respective `public` schemas in a newly initialized cluster.

Update the local `.env` with the following values. Replace each password placeholder with its URL-encoded value.

```dotenv
DATABASE_URL=postgresql://example_user:DEV_PASSWORD@127.0.0.1:5432/blueprint
DB_DEVELOPMENT_TARGET=127.0.0.1:5432/blueprint/example_user
SHADOW_DATABASE_URL=postgresql://blueprint_shadow_user:SHADOW_PASSWORD@127.0.0.1:5432/blueprint_shadow
DB_SHADOW_TARGET=127.0.0.1:5432/blueprint_shadow/blueprint_shadow_user
APP_ORIGIN=http://127.0.0.1:3000
```

Guarded URLs require the literal loopback address, explicit port, lowercase database and role identifiers, a password, and no query options. Change the identities with the URLs if you use a different PostgreSQL port. Development and Prisma CLI commands read the local `.env` with process environment values taking precedence. Keep it out of version control. Set `APP_ORIGIN` to the HTTP(S) origin you visit, without a path, query, fragment, or credentials. Update it if you change the app’s host or port.

Read the SQL under `prisma/migrations/`. Deliberately apply it to your own local development database, then run the optional seed if you want sample content.

```sh
yarn db:migrate:deploy --target=development
yarn db:seed --target=development
yarn dev
```

At `/notes`, add a synthetic note, reload to confirm it persists, and delete it. Seeding is repeatable and creates one sample note. For a schema change, use `yarn db:migrate:dev --target=development --name <name>` with a fresh, empty shadow database. Prisma recreates schema objects in the shadow and may apply existing pending migrations to the selected development database. Review those migrations before drafting. The wrapper uses `--create-only` for the new SQL and closes standard input to prevent accepting a reset prompt. Prisma can refuse changes that require a data-loss confirmation. See the [schema diff procedure](docs/example-removal.md#add-a-forward-migration-when-history-has-been-applied) for the notes removal. Review the draft, then apply it deliberately with the deploy command. To stop the private cluster you started above, run `pg_ctl -D "$pg_local/data" -m fast -w stop`.

### Check and run the build

The `Quality` workflow reports one `quality` check on pull requests and pushes to `main`. On a fresh GitHub-hosted runner it verifies the pinned tools, installs dependencies immutably, audits dependencies, checks types, lints and checks formatting, and runs unit and component tests. It then builds the app and runs PostgreSQL integration and full paired Chromium against that build. The workflow uses a read-only contents token, discards checkout credentials, and uses disposable database fixtures with step-local credentials. Missing fixture or browser prerequisites fail the check. [Workflow definition](.github/workflows/quality.yml)

`yarn audit:dependencies` runs `yarn npm audit --all --recursive` against the resolved npm dependency graph, including direct and transitive, production and development dependencies. An advisory or registry/tooling failure exits nonzero and fails CI. Record the advisory ID, affected dependency path and reviewed disposition, or record the tooling failure with its output. This check covers npm advisories. Action, operating system, container image and source scanning are outside its scope. [Yarn audit](https://yarnpkg.com/cli/npm/audit)

Dependabot is configured to request weekly updates for root npm dependencies managed by Yarn and for GitHub Actions, with limits of three and two open version-update PRs respectively. Updates follow the standard PR review and signoff process. The YAML defines the intended schedule. Activity and required-check enforcement depend on the repository's GitHub setup. [Dependabot configuration](.github/dependabot.yml) · [Development workflow](docs/development-workflow.md#solo-maintainer-signoff)

Node 24.22.2 and PostgreSQL 18.6 are the approved pins for isolated verification. Node 24.22.3 and PostgreSQL 18.7 shipped subsequent security fixes. Review and approve a supported baseline before wider or live use. [Node security release](https://nodejs.org/en/blog/release/v24.22.3) · [PostgreSQL security release](https://www.postgresql.org/about/news/postgresql-187-1712-1616-1520-1425-and-19-rc-2-released-3442/)

To run the local quality checks and the built shell suite after installing dependencies:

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

Playwright **1.65.0** pairs with Chromium and Chromium Headless Shell revision **1254**, browser version **158.0.8127.18**. Use the project installer above. On supported Linux hosts that need system dependencies, use `yarn playwright install --with-deps chromium`. The shell suite starts the built app on loopback port 4173 with an inert database URL. The full Chromium suite also needs port 4174. Keep both ports free before running the full suite.

Build first for integration and full browser tests. Use a private disposable PostgreSQL 18.6 cluster and distinct empty databases and login roles for integration and browser tests. Follow the role and database setup above for each. Revoke default `PUBLIC` database access on that cluster, including on `postgres`, `template1`, and each fixture database. Each test login must own its database, be able to create in its `public` schema, lack elevated privileges and role memberships, and be unable to connect to any other database. Each fixture database must also deny CONNECT to other ordinary logins. The dedicated identities differ from the development and shadow identities. Keep credentials local.

- For `yarn test:integration`, inject the development comparison identity as `DB_DEVELOPMENT_TARGET`, plus the isolated integration identity and URL as `DB_TEST_TARGET` and `TEST_DATABASE_URL`. The suite applies the reviewed migration, exercises the lifecycle over IPv4 and IPv6 loopback, cleans up its fixture rows, and leaves history for inspection. Start each run with a fresh fixture database on a host with both loopback families enabled.
- For `yarn test:e2e`, first use `yarn db:migrate:deploy --target=test` with `DB_TEST_TARGET` and `TEST_DATABASE_URL` pointing to the empty browser database. Supply the distinct `DB_DEVELOPMENT_TARGET` for both commands. For the suite invocation, pass the browser identity and URL as `DB_BROWSER_TARGET` and `BROWSER_DATABASE_URL`. If supplied, `DB_TEST_TARGET` and `DB_SHADOW_TARGET` must identify separate fixtures. Use a migrated, unseeded browser database.

Run the production build from the repository root with injected runtime configuration. The following local smoke command leaves notes disabled when the switch is unset. Supply your own local URL to exercise readiness.

```sh
HOST=127.0.0.1 APP_ORIGIN=http://127.0.0.1:3000 \
  DATABASE_URL=postgresql://example_user:example_password@127.0.0.1:5432/blueprint \
  yarn start
```

`yarn start` reads the build outputs and the injected environment. It does not read `.env`, migrate, or seed. `HOST` defaults to `127.0.0.1` in development and `0.0.0.0` in production. `PORT` defaults to `3000` and `LOG_LEVEL` to `info`. `/healthz` reports process liveness. `/readyz` checks database reachability, including with an empty application schema. Use migration history to verify migrations. Express proxy trust is off by default. If your deployment needs forwarded headers, configure trust for the known proxy addresses or subnets, have that proxy overwrite client-supplied forwarding headers, and restrict direct access to the app listener.

To start a project without notes, follow [manual example removal](docs/example-removal.md).

## Build and run the container

Use the [approved isolated verification baseline](#check-and-run-the-build). Node 24.22.3 and PostgreSQL 18.7 contain security fixes after these image and fixture pins. Review and approve a supported baseline before wider or live use. Build from the repository root with Docker and BuildKit. The build downloads the pinned tooling and dependencies and compiles without a database or credentials.

```sh
docker build -t blueprint:local .
```

The image runs as a non-root user with `NODE_ENV=production`. Supply `APP_ORIGIN` as the browser-facing HTTP(S) origin and `DATABASE_URL` as a PostgreSQL URL reachable from the container. `HOST` defaults to `0.0.0.0` inside the container and `PORT` to `3000`. Set `PORT` if you need a different container port, and publish or route traffic to that port. For an isolated shell smoke with no database, use an inert URL:

```sh
docker run --rm --name blueprint-local --stop-timeout 15 \
  -p 127.0.0.1:8080:3000 \
  -e APP_ORIGIN=http://127.0.0.1:8080 \
  -e DATABASE_URL=postgresql://127.0.0.1:1/blueprint \
  blueprint:local
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). `/healthz` returns 200 and `/readyz` returns 503 with the inert URL. To check database readiness, attach the app to a private network with a disposable PostgreSQL service. Use that service's network address in the URL. Inject the URL at runtime through your secret source, or export it in your shell and pass `-e DATABASE_URL` without a value.

Notes are off by default. For an isolated notes smoke, apply the reviewed migrations to a separate disposable database using the guarded test command above. Run the migration tooling outside the app container with loopback access to the fixture, for example in the database container's network namespace. Run the app on the private network with the fixture's network address in `DATABASE_URL`, `EXAMPLE_NOTES_ENABLED=true` and an `APP_ORIGIN` that matches the origin you visit. Use synthetic notes because the example allows public reads and writes. App startup only starts the server. Schema changes and seeding are separate operations.

Run `docker stop blueprint-local` to send SIGTERM and let in-flight work drain. Keep the stop timeout above the application's ten-second shutdown deadline.

Follow the [production migration runbook](docs/production-migrations.md) to review, dispatch and verify schema changes through the separate manual workflow.
