import { spawn, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  appendFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServerIdentity } from "node:tls";
import { fileURLToPath } from "node:url";
import type pg from "pg";

const target = "production";
const schema = "public";
const confirmation = "migrate production";
const checkout = new URL("../", import.meta.url);
const migrationsDirectory = new URL("prisma/migrations/", checkout);
const prismaVersion = "7.10.1";
const engineRevision = "d1b3f377ca835d73fd50954a5e22128b9ebdd6b8";
const deployTimeout = 10 * 60 * 1000;
const shaPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const identifierPattern = /^[a-z_][a-z0-9_]{0,62}$/;
const loginPattern = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

export function validateDispatch(env: NodeJS.ProcessEnv, event: unknown) {
  const {
    GITHUB_EVENT_NAME: eventName,
    GITHUB_REF: ref,
    GITHUB_ACTOR: actor,
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_SHA: sha,
    MIGRATION_CHECKOUT_SHA: head,
    MIGRATION_TRIGGERING_ACTOR: triggeringActor,
    MIGRATION_OPERATORS: policy,
    MIGRATION_TARGET_SHA256: configDigest,
  } = env;
  const inputs = isRecord(event) ? event.inputs : undefined;
  const operators = policy?.split(",").map((name) => name.trim()) ?? [];
  if (
    eventName !== "workflow_dispatch" ||
    ref !== "refs/heads/main" ||
    attempt !== "1" ||
    !run ||
    !/^[1-9]\d{0,19}$/.test(run) ||
    !sha ||
    !shaPattern.test(sha) ||
    head !== sha ||
    !isRecord(inputs) ||
    inputs.target !== target ||
    inputs.confirmation !== confirmation ||
    inputs.reviewed_sha !== sha ||
    !actor ||
    actor !== triggeringActor ||
    !operators.every((name) => loginPattern.test(name)) ||
    !operators.includes(actor.toLowerCase()) ||
    !configDigest ||
    !digestPattern.test(configDigest)
  ) {
    throw new Error("Dispatch rejected.");
  }
  return {
    run,
    sha,
    configDigest,
    evidence: `${run}:1:${sha}:${target}:${configDigest}`,
  };
}

export function readTargetConfig(
  raw: string | undefined,
  expectedDigest: string,
) {
  if (!raw || raw.length > 24_000 || digest(raw) !== expectedDigest) {
    throw new Error("Target configuration rejected.");
  }
  const config: unknown = JSON.parse(raw);
  if (
    !isRecord(config) ||
    Object.keys(config).sort().join(",") !== "ca,database,host,port,role" ||
    typeof config.host !== "string" ||
    !/^[a-z0-9.-]{1,253}$/.test(config.host) ||
    !config.host
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    new URL(`https://${config.host}`).hostname !== config.host ||
    typeof config.port !== "number" ||
    !Number.isInteger(config.port) ||
    config.port < 1 ||
    config.port > 65535 ||
    typeof config.database !== "string" ||
    !identifierPattern.test(config.database) ||
    typeof config.role !== "string" ||
    !identifierPattern.test(config.role) ||
    typeof config.ca !== "string" ||
    !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(
      config.ca,
    ) ||
    !new X509Certificate(config.ca).ca
  ) {
    throw new Error("Target configuration rejected.");
  }
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    role: config.role,
    ca: config.ca,
  };
}

type TargetConfig = ReturnType<typeof readTargetConfig>;

export function readPassword(
  raw: string | undefined,
  expected: Pick<TargetConfig, "host" | "port" | "role" | "database">,
) {
  // Parse the original path and query before a URL parser can normalize them.
  const parts =
    raw && raw.length <= 8192 && !/[\s\\#]/u.test(raw)
      ? /^postgres(?:ql)?:\/\/([^:/@?]+):([^/@?]+)@([^/?]+)\/([^/?]+)(?:\?([^?]+))?$/.exec(
          raw,
        )
      : null;
  if (
    !parts ||
    parts[3] !== `${expected.host}:${expected.port}` ||
    decodeURIComponent(parts[1]) !== expected.role ||
    decodeURIComponent(parts[4]) !== expected.database
  ) {
    throw new Error("Credential rejected.");
  }
  const password = decodeURIComponent(parts[2]);
  if (
    !password ||
    Array.from(password).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error("Credential rejected.");
  }
  const keys = new Set<string>();
  for (const pair of parts[5]?.split("&") ?? []) {
    const [name, value, ...rest] = pair.split("=");
    const key = decodeURIComponent(name.replaceAll("+", " "));
    if (
      value === undefined ||
      rest.length ||
      keys.has(key) ||
      !(
        (key === "schema" && decodeURIComponent(value) === schema) ||
        (key === "sslmode" && decodeURIComponent(value) === "require")
      )
    ) {
      throw new Error("Credential query rejected.");
    }
    keys.add(key);
  }
  return password;
}

export function rejectAmbientOverrides(env: NodeJS.ProcessEnv) {
  const overrides =
    /^(?:PG|PRISMA_|DOTENV|LD_|DYLD_)|^(?:DATABASE_URL|SHADOW_DATABASE_URL|DIRECT_URL|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|SSL_CERT_FILE|SSL_CERT_DIR)$/;
  if (
    Object.entries(env).some(
      ([name, value]) => value !== undefined && overrides.test(name),
    )
  ) {
    throw new Error("Ambient connection override rejected.");
  }
}

type ReviewedMigration = { name: string; checksum: string };
type HistoryEntry = {
  id: string;
  name: string;
  checksum: string;
  valid_times: boolean;
  finished: boolean;
  rolled_back: boolean;
  steps: number;
};

export function validateHistory(
  rows: HistoryEntry[],
  reviewed: ReviewedMigration[],
) {
  const ids = new Set<string>();
  let applied = 0;
  if (rows.length === 0) {
    throw new Error("Migration history rejected.");
  }
  for (const row of rows) {
    const expected = reviewed[applied];
    if (
      !expected ||
      row.name !== expected.name ||
      row.checksum !== expected.checksum ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) ||
      ids.has(row.id) ||
      !row.valid_times ||
      row.finished === row.rolled_back ||
      row.steps !== (row.finished ? 1 : 0)
    ) {
      throw new Error("Migration history rejected.");
    }
    ids.add(row.id);
    if (row.finished) applied++;
  }
  return applied;
}

async function readReviewedMigrations() {
  const entries = await readdir(migrationsDirectory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.name !== "migration_lock.toml")
    .map((entry) => {
      if (
        !entry.isDirectory() ||
        !/^[0-9]{14}_[a-zA-Z0-9_-]+$/.test(entry.name) ||
        entry.name.length > 255
      ) {
        throw new Error("Migration directory rejected.");
      }
      return entry.name;
    })
    .sort();
  return Promise.all(
    names.map(async (name) => {
      const files = await readdir(new URL(`${name}/`, migrationsDirectory), {
        withFileTypes: true,
      });
      if (
        !files.some((entry) => entry.name === "migration.sql" && entry.isFile())
      ) {
        throw new Error("Migration file rejected.");
      }
      const sql = await readFile(
        new URL(`${name}/migration.sql`, migrationsDirectory),
      );
      return { name, checksum: digest(sql) };
    }),
  );
}

async function checkIdentity(client: pg.Client, expected: TargetConfig) {
  const {
    rows: [observed],
  } = await client.query<{
    database: string;
    role: string;
    login: string;
    port: number;
    safe: boolean;
  }>(`
    SELECT pg_catalog.current_database() AS database, current_user AS role, session_user AS login,
      pg_catalog.inet_server_port() AS port,
      (
        (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid())
        AND pg_catalog.current_schema() = 'public'
        AND pg_catalog.current_schemas(false) = ARRAY['public']::pg_catalog.name[]
        AND pg_catalog.current_setting('search_path') IN ('public', '"public"')
        AND pg_catalog.has_schema_privilege(r.oid, 'public', 'USAGE')
        AND pg_catalog.has_schema_privilege(r.oid, 'public', 'CREATE')
        AND NOT pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CREATE')
        AND NOT EXISTS (
          SELECT FROM pg_catalog.pg_namespace
          WHERE nspname <> 'public' AND pg_catalog.has_schema_privilege(r.oid, oid, 'CREATE')
        )
        AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = r.oid)
      ) AS safe
    FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user
  `);
  if (
    !observed?.safe ||
    observed.database !== expected.database ||
    observed.role !== expected.role ||
    observed.login !== expected.role ||
    observed.port !== expected.port
  ) {
    throw new Error("Database identity rejected.");
  }
}

async function checkDatabaseHistory(
  client: pg.Client,
  reviewed: ReviewedMigration[],
) {
  // Namespace dependencies cover relations, types and objects outside Prisma's model.
  const {
    rows: [catalog],
  } = await client.query<{
    has_history: boolean;
    valid_history_table: boolean;
    has_other_objects: boolean;
  }>(`
    WITH history AS (
      SELECT c.* FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = '_prisma_migrations'
    )
    SELECT EXISTS (SELECT FROM history) AS has_history,
      EXISTS (
        SELECT FROM history h
        WHERE h.relkind = 'r' AND h.relpersistence = 'p'
          AND NOT (h.relrowsecurity OR h.relhasrules OR h.relhastriggers OR h.relispartition)
          AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhrelid = h.oid OR inhparent = h.oid)
          -- The only index Prisma creates on this relation backs its primary key.
          AND (SELECT count(*) FROM pg_index WHERE indrelid = h.oid) = 1
          AND EXISTS (
            SELECT FROM pg_constraint AS pk
            JOIN pg_index AS idx ON idx.indexrelid = pk.conindid AND idx.indrelid = h.oid
            JOIN pg_attribute AS key_column ON key_column.attrelid = h.oid
              AND key_column.attname = 'id' AND NOT key_column.attisdropped
            WHERE pk.conrelid = h.oid AND pk.contype = 'p'
              AND pk.convalidated AND NOT pk.condeferrable
              AND pk.conkey = ARRAY[key_column.attnum]
              AND idx.indisprimary AND idx.indisunique AND idx.indimmediate
              AND idx.indisvalid AND idx.indisready AND idx.indislive
              AND idx.indnkeyatts = 1 AND idx.indnatts = 1 AND idx.indkey[0] = key_column.attnum
              AND idx.indexprs IS NULL AND idx.indpred IS NULL
          )
          -- PostgreSQL 18 records the pinned column NOT NULL constraints here.
          AND (
            SELECT array_agg(concat(c.contype, ':', a.attname) ORDER BY c.contype, a.attname COLLATE "C")
              = ARRAY['n:applied_steps_count', 'n:checksum', 'n:id', 'n:migration_name', 'n:started_at', 'p:id']
              AND bool_and(c.convalidated AND c.conenforced)
            FROM pg_constraint AS c
            LEFT JOIN pg_attribute AS a ON a.attrelid = h.oid
              AND c.conkey = ARRAY[a.attnum] AND NOT a.attisdropped
            WHERE c.conrelid = h.oid
          )
          AND (
            SELECT array_agg(
              a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text
              ORDER BY a.attname COLLATE "C"
            ) = ARRAY[
              'applied_steps_count integer true', 'checksum character varying(64) true',
              'finished_at timestamp with time zone false', 'id character varying(36) true',
              'logs text false', 'migration_name character varying(255) true',
              'rolled_back_at timestamp with time zone false', 'started_at timestamp with time zone true'
            ] AND bool_and(
              a.attidentity = '' AND a.attgenerated = '' AND
              pg_get_expr(d.adbin, d.adrelid) IS NOT DISTINCT FROM CASE a.attname
                WHEN 'applied_steps_count' THEN '0'
                WHEN 'started_at' THEN 'now()'
              END
            )
            FROM pg_attribute AS a
            LEFT JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = h.oid AND a.attnum > 0 AND NOT a.attisdropped
          )
      ) AS valid_history_table,
      EXISTS (
        SELECT FROM pg_depend
        WHERE refclassid = 'pg_namespace'::regclass AND refobjid = 'public'::regnamespace
          AND NOT (classid = 'pg_class'::regclass AND objid IN (SELECT oid FROM history))
      ) AS has_other_objects
  `);
  if (!catalog.has_history) {
    if (catalog.has_other_objects)
      throw new Error("Public schema is not fresh.");
    return;
  }
  if (!catalog.valid_history_table) {
    throw new Error("Migration history table rejected.");
  }
  const { rows } = await client.query<HistoryEntry>(`
    SELECT id, migration_name AS name, checksum, applied_steps_count AS steps,
      finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back,
      (
        isfinite(started_at)
        AND started_at IS DISTINCT FROM lag(started_at) OVER sequence
        AND coalesce(lag(coalesce(rolled_back_at, finished_at)) OVER sequence <= started_at, true)
        AND coalesce(isfinite(finished_at) AND finished_at >= started_at, true)
        AND coalesce(isfinite(rolled_back_at) AND rolled_back_at >= started_at, true)
      ) AS valid_times
    FROM public._prisma_migrations
    WINDOW sequence AS (ORDER BY started_at, id COLLATE "C")
    ORDER BY started_at, id COLLATE "C"
  `);
  const applied = validateHistory(rows, reviewed);
  if (applied === 0 && catalog.has_other_objects) {
    throw new Error("Public schema contains objects with no applied history.");
  }

  // Prisma also selects logs, which the history validation does not read.
  // The pinned engine needs these write privileges for pending SQL and failure logging.
  const {
    rows: [privileges],
  } = await client.query<{ allowed: boolean }>(
    `
      SELECT has_column_privilege('public._prisma_migrations', 'logs', 'SELECT')
        AND (NOT $1::boolean OR NOT EXISTS (
          SELECT FROM (VALUES
            ('id', 'INSERT'),
            ('checksum', 'INSERT'),
            ('started_at', 'INSERT'),
            ('migration_name', 'INSERT'),
            ('applied_steps_count', 'UPDATE'),
            ('finished_at', 'UPDATE'),
            ('logs', 'UPDATE')
          ) AS required(column_name, privilege)
          WHERE has_column_privilege(
            'public._prisma_migrations', required.column_name, required.privilege
          ) IS NOT TRUE
        )) AS allowed
    `,
    [applied < reviewed.length],
  );
  if (!privileges?.allowed) {
    throw new Error("Migration history privileges rejected.");
  }
}

async function preflight(
  connection: TargetConfig,
  password: string,
  reviewed: ReviewedMigration[],
) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.role,
    password,
    ssl: {
      ca: connection.ca,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) =>
        checkServerIdentity(connection.host, cert),
    },
    application_name: "blueprint_migration_preflight",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
  });
  client.on("error", () => {
    // The enclosing stage reports failures without driver details.
  });
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await checkIdentity(client, connection);
    await client.query("SET LOCAL search_path = pg_catalog");
    await checkDatabaseHistory(client, reviewed);
    await client.query("ROLLBACK");
  } finally {
    // Closing the session also rolls back a preflight that failed partway through.
    await client.end();
  }
}

async function localPrisma(engineName: string | undefined) {
  if (!engineName || !/^schema-engine-[a-z0-9][a-z0-9.-]*$/.test(engineName)) {
    throw new Error("Pinned Prisma engine required.");
  }
  const manifest: unknown = JSON.parse(
    await readFile(
      new URL("node_modules/prisma/package.json", checkout),
      "utf8",
    ),
  );
  const cli = fileURLToPath(
    new URL("node_modules/prisma/build/index.js", checkout),
  );
  const engine = fileURLToPath(
    new URL(`node_modules/@prisma/engines/${engineName}`, checkout),
  );
  if (!isRecord(manifest) || manifest.version !== prismaVersion) {
    throw new Error("Pinned Prisma CLI required.");
  }
  await access(cli, constants.R_OK);
  await access(engine, constants.X_OK);
  return { cli, engine };
}

async function verifyTooling(env: NodeJS.ProcessEnv) {
  const head = env.MIGRATION_CHECKOUT_SHA;
  if (!head || !shaPattern.test(head) || head !== env.GITHUB_SHA) {
    throw new Error("Reviewed checkout required.");
  }
  const { default: platform } = await import("@prisma/get-platform");
  const engineName = `schema-engine-${await platform.getBinaryTargetForCurrentPlatform()}`;
  const { engine } = await localPrisma(engineName);
  const version = spawnSync(engine, ["--version"], {
    env: {},
    encoding: "utf8",
    timeout: 5000,
    killSignal: "SIGKILL",
  });
  if (
    version.status !== 0 ||
    version.stdout.trim() !== `schema-engine-cli ${engineRevision}`
  ) {
    throw new Error("Pinned Prisma engine required.");
  }
  await appendFile(
    env.GITHUB_OUTPUT ?? "",
    `engine=${engineName}\ncheckout_sha=${head}\n`,
  );
}

function prismaDeploy(cli: string, env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cli, "migrate", "deploy", "--config", "prisma.config.ts"],
      {
        cwd: fileURLToPath(checkout),
        env,
        stdio: "ignore",
        detached: true,
      },
    );
    const stop = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The process group may already have exited.
      }
    };
    const timer = setTimeout(stop, deployTimeout);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (code === 0) resolve();
      else reject(new Error("Prisma deployment failed or was interrupted."));
    });
  });
}

async function run() {
  const env = process.env;
  let stage = "validate dispatch";
  let context = target;
  try {
    const mode = process.argv[2];
    if (process.argv.length !== 3) throw new Error("Invalid mode.");
    if (mode === "verify-tooling") {
      stage = "verify pinned tooling";
      rejectAmbientOverrides(env);
      await verifyTooling(env);
      console.log(`${context} | ${stage} | passed`);
      return;
    }
    if (mode !== "validate" && mode !== "deploy")
      throw new Error("Invalid mode.");
    const event: unknown = JSON.parse(
      await readFile(env.GITHUB_EVENT_PATH ?? "", "utf8"),
    );
    const dispatch = validateDispatch(env, event);
    context = `${target} run=${dispatch.run} sha=${dispatch.sha}`;
    if (mode === "validate") {
      await appendFile(
        env.GITHUB_OUTPUT ?? "",
        `evidence=${dispatch.evidence}\n`,
      );
      console.log(`${context} | ${stage} | passed`);
      return;
    }
    if (env.MIGRATION_VALIDATION_EVIDENCE !== dispatch.evidence) {
      throw new Error("Validation evidence rejected.");
    }
    stage = "validate target settings";
    rejectAmbientOverrides(env);
    const connection = readTargetConfig(
      env.MIGRATION_TARGET_CONFIG,
      dispatch.configDigest,
    );
    const password = readPassword(env.MIGRATION_DATABASE_URL, connection);
    const { cli, engine } = await localPrisma(env.MIGRATION_PRISMA_ENGINE);
    stage = "read reviewed migrations";
    const reviewed = await readReviewedMigrations();
    stage = "read-only database preflight";
    console.log(`${context} | ${stage} | started`);
    await preflight(connection, password, reviewed);
    console.log(`${context} | ${stage} | passed`);
    // Prisma would create empty history even though there is no SQL to apply.
    if (reviewed.length === 0) {
      console.log(`${context} | no reviewed migrations | passed`);
      return;
    }
    stage = "Prisma migrate deploy";
    const privateDirectory = await mkdtemp(
      join(tmpdir(), "blueprint-migration-"),
    );
    try {
      const caPath = join(privateDirectory, "postgres-ca.pem");
      await writeFile(caPath, connection.ca, { flag: "wx", mode: 0o600 });
      const url = new URL(
        `postgresql://${connection.role}:${encodeURIComponent(password)}@${connection.host}:${connection.port}/${connection.database}`,
      );
      url.search = new URLSearchParams({
        schema,
        sslmode: "require",
        sslaccept: "strict",
        sslcert: caPath,
        application_name: "blueprint_migration_prisma",
        connect_timeout: "5",
      }).toString();
      console.log(`${context} | ${stage} | started`);
      // Reuse prisma.config.ts with an empty dotenv source and no inherited overrides.
      await prismaDeploy(cli, {
        DATABASE_URL: url.toString(),
        DOTENV_CONFIG_PATH: "/dev/null",
        DOTENV_CONFIG_QUIET: "true",
        CHECKPOINT_DISABLE: "1",
        PRISMA_HIDE_UPDATE_MESSAGE: "1",
        PRISMA_SCHEMA_ENGINE_BINARY: engine,
        SSL_CERT_FILE: caPath,
        SSL_CERT_DIR: privateDirectory,
        HOME: privateDirectory,
        TMPDIR: privateDirectory,
      });
    } finally {
      await rm(privateDirectory, { recursive: true, force: true });
    }
    console.log(`${context} | ${stage} | passed`);
  } catch {
    console.error(`${context} | ${stage} | refused or failed`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await run();
