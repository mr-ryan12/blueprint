FROM docker.io/library/node:24.22.2-bookworm@sha256:8fa96264f302f58bbb13aa7339c541547b56975766ce956c875da149452a3e40 AS lock-inputs
WORKDIR /app

ENV COREPACK_DEFAULT_TO_LATEST=0
COPY .nvmrc package.json yarn.lock .yarnrc.yml ./
COPY .yarn/patches/ .yarn/patches/
RUN npm install --global corepack@0.36.0 \
    && corepack enable yarn \
    && corepack install \
    && test "$(node --version)" = "v$(cat .nvmrc)" \
    && test "$(corepack --version)" = "0.36.0" \
    && test "$(yarn --version)" = "4.18.1" \
    && sha256sum package.json yarn.lock > /tmp/lock-inputs.sha256

FROM lock-inputs AS build
RUN yarn install --immutable && sha256sum -c /tmp/lock-inputs.sha256
# Prime the pinned Prisma CLI's native engine before the offline build.
RUN yarn prisma --version
COPY . .
RUN --network=none yarn build

FROM lock-inputs AS production-dependencies
RUN yarn workspaces focus --production && sha256sum -c /tmp/lock-inputs.sha256

FROM docker.io/library/node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
WORKDIR /app

ENV NODE_ENV=production
COPY --from=production-dependencies /app/package.json ./
COPY --from=production-dependencies /app/node_modules/ ./node_modules/
# The bootstrap bundles the generated Prisma client. Its WASM query compiler
# and PostgreSQL adapter come from the production dependencies.
COPY --from=build /app/build/ ./build/

USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "build/bootstrap/index.js"]
