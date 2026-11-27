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
yarn dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The home page renders on the server and can run without a database or secrets. Development loads a local `.env` if present.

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

The Chromium tests start the built shell on loopback port 4173. To start the build yourself, run `HOST=127.0.0.1 yarn start` from the repository root. It starts the Node bootstrap, which reads the Router build and browser assets from `build/`. `PORT` defaults to 3000. The production command reads the process environment.
