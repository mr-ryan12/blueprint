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
yarn dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Development loads the local `.env`, with process environment values taking precedence. The shell accepts the placeholder database URL and starts without contacting PostgreSQL.

Set `DATABASE_URL` to a PostgreSQL URL with a host and database name and `APP_ORIGIN` to the trusted public HTTP(S) origin. Update the origin if you change the development URL. `HOST` defaults to `127.0.0.1` in development and `0.0.0.0` in production. `PORT` defaults to `3000` and `LOG_LEVEL` to `info`. Set `EXAMPLE_NOTES_ENABLED` to `true` or `false` to override its mode default of enabled in development and disabled in production.

Express proxy trust is off by default. If a deployment needs forwarded headers, configure Express to trust only the known proxy addresses or subnets. Require that proxy to overwrite client-supplied forwarding headers and restrict direct access to the application listener. Set `APP_ORIGIN` explicitly to the public origin.

## Check and run the build

```sh
yarn audit:dependencies
yarn typecheck
yarn lint
yarn format:check
yarn test
yarn build
yarn playwright install chromium
yarn test:e2e
```

The build runs without application environment values. The Chromium tests start the built shell on loopback port 4173 with an inert database URL placeholder. The planned T5 database tests will require an explicitly configured, isolated test database and a dedicated role with access only to test data. The development, shared and production databases must stay outside test migrations and cleanup.

T5 will load the local `.env` for Prisma CLI commands through `prisma.config.ts`. Client generation will work without a database URL. Migration and seed commands will validate their configured targets before connecting. The separate application runtime uses the development and production loading rules above.

To start the build yourself, inject configuration into the process environment and run `yarn start` from the repository root. The production command reads the Router build and browser assets from `build/` and uses only the injected environment. For a local smoke test, use these placeholder values.

```sh
HOST=127.0.0.1 APP_ORIGIN=http://127.0.0.1:3000 \
  DATABASE_URL=postgresql://example_user:example_password@127.0.0.1:5432/blueprint \
  yarn start
```
