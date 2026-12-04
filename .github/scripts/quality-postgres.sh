#!/usr/bin/env bash
set -euo pipefail
set +x

postgres_image=docker.io/library/postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42
container_id=
container_name=
owner_label=blueprint.quality.fixture

cleanup() {
  local result=$?
  local observed_id observed_owner
  # Recover the ID if create was interrupted after the Docker daemon received it.
  if [[ -z "$container_id" && -n "$container_name" ]]; then
    read -r observed_id observed_owner < <(
      timeout --kill-after=1s 5s docker inspect --type container \
        --format '{{.Id}} {{index .Config.Labels "blueprint.quality.fixture"}}' "$container_name" 2>/dev/null
    ) || true
    if [[ "$observed_id" =~ ^[0-9a-f]{64}$ && "$observed_owner" == "$container_name" ]]; then
      container_id=$observed_id
    fi
  fi
  if [[ -n "$container_id" ]]; then
    if ! timeout --kill-after=5s 30s docker rm --force --volumes "$container_id" >/dev/null; then
      echo 'Could not remove the job-owned PostgreSQL fixture.' >&2
      if (( result == 0 )); then result=1; fi
    fi
  fi
  exit "$result"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -e .env || -L .env ]]; then
  echo 'Run the CI fixture from a clean checkout without a .env file.' >&2
  exit 1
fi
unset DATABASE_URL SHADOW_DATABASE_URL DB_SHADOW_TARGET DB_TEST_TARGET TEST_DATABASE_URL DB_BROWSER_TARGET BROWSER_DATABASE_URL

timeout --kill-after=5s 120s docker pull "$postgres_image"
port=$(node --input-type=module <<'JS'
import { createServer } from "node:net";

const probe = createServer().listen(0, "127.0.0.1", () => {
  console.log(probe.address().port);
  probe.close();
});
JS
)

fixture_password() {
  openssl rand -hex 24
}

admin_password=$(fixture_password)
integration_password=$(fixture_password)
browser_password=$(fixture_password)
integration_url="postgresql://integration_owner:$integration_password@127.0.0.1:$port/quality_integration"
browser_url="postgresql://browser_owner:$browser_password@127.0.0.1:$port/quality_browser"
printf '::add-mask::%s\n' "$admin_password" "$integration_password" "$browser_password" "$integration_url" "$browser_url"

container_name="blueprint-quality-$(openssl rand -hex 12)"
container_id=$(POSTGRES_PASSWORD="$admin_password" timeout --kill-after=5s 20s docker create \
  --pull=never --network=host --env POSTGRES_PASSWORD --env "PGPORT=$port" \
  --name "$container_name" --label "$owner_label=$container_name" \
  --env 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=trust --locale=C -E UTF8' \
  "$postgres_image" postgres -c listen_addresses=127.0.0.1 -p "$port")
unset admin_password
timeout --kill-after=5s 20s docker start "$container_id" >/dev/null

fixture_psql() {
  timeout --kill-after=1s 5s docker exec -i "$container_id" \
    psql -X -w -h /var/run/postgresql -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

# The official image initializes through a socket-only server before opening TCP.
deadline=$((SECONDS + 60))
until [[ $(fixture_psql -Atc 'SHOW listen_addresses' 2>/dev/null) == 127.0.0.1 ]]; do
  if (( SECONDS >= deadline )); then
    echo 'The job-owned PostgreSQL fixture did not start on loopback.' >&2
    exit 1
  fi
  sleep 1
done
if [[ $(fixture_psql -Atc 'SHOW server_version_num') != 180006 ]]; then
  echo 'The job-owned PostgreSQL fixture must report version 180006.' >&2
  exit 1
fi

fixture_psql <<SQL
CREATE ROLE integration_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$integration_password';
CREATE ROLE browser_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$browser_password';
CREATE DATABASE quality_integration OWNER integration_owner;
CREATE DATABASE quality_browser OWNER browser_owner;
REVOKE CONNECT ON DATABASE postgres, template0, template1, quality_integration, quality_browser FROM PUBLIC;
SQL
unset integration_password browser_password

development_target="127.0.0.1:$port/quality_development/development_owner"
integration_target="127.0.0.1:$port/quality_integration/integration_owner"
browser_target="127.0.0.1:$port/quality_browser/browser_owner"

# The unchanged guard in each entry point checks the TCP server address, port,
# version, ownership, privileges and exclusive database access before writes.
DB_DEVELOPMENT_TARGET="$development_target" DB_TEST_TARGET="$integration_target" \
  TEST_DATABASE_URL="$integration_url" yarn test:integration
unset integration_url

yarn playwright install --with-deps chromium
DB_DEVELOPMENT_TARGET="$development_target" DB_TEST_TARGET="$browser_target" \
  TEST_DATABASE_URL="$browser_url" yarn db:migrate:deploy --target=test
DB_DEVELOPMENT_TARGET="$development_target" DB_TEST_TARGET="$integration_target" \
  DB_BROWSER_TARGET="$browser_target" BROWSER_DATABASE_URL="$browser_url" yarn test:e2e
