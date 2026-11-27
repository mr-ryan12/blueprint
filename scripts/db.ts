import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { fileURLToPath } from "node:url";
import { config as loadEnvironment } from "dotenv";
import type pg from "pg";
import {
  DatabaseTargetError,
  selectDatabaseTarget,
  withVerifiedDatabaseTarget,
} from "../app/lib/db-target.server";

const root = new URL("../", import.meta.url);
const migrations = new URL("prisma/migrations/", root);
const initialMigration = "20261127000000_init_example_note";

// PostgreSQL 18.6 definitions for the initial migration and Prisma's history table.
// An additional reviewed migration needs its own expected schema before test writes.
const initialSchema = [
  "relation|ExampleNote|r|p",
  "relation|ExampleNote_createdAt_id_idx|i|p",
  "relation|ExampleNote_pkey|i|p",
  "relation|_prisma_migrations|r|p",
  "relation|_prisma_migrations_pkey|i|p",
  "column|ExampleNote|id|uuid|true|gen_random_uuid()|",
  "column|ExampleNote|content|character varying(500)|true||",
  "column|ExampleNote|createdAt|timestamp(3) with time zone|true|CURRENT_TIMESTAMP|",
  "column|_prisma_migrations|id|character varying(36)|true||",
  "column|_prisma_migrations|checksum|character varying(64)|true||",
  "column|_prisma_migrations|finished_at|timestamp with time zone|false||",
  "column|_prisma_migrations|migration_name|character varying(255)|true||",
  "column|_prisma_migrations|logs|text|false||",
  "column|_prisma_migrations|rolled_back_at|timestamp with time zone|false||",
  "column|_prisma_migrations|started_at|timestamp with time zone|true|now()|",
  "column|_prisma_migrations|applied_steps_count|integer|true|0|",
  "constraint|ExampleNote|ExampleNote_content_nonblank|CHECK (content::text ~ '[^[:space:]]'::text)",
  "constraint|ExampleNote|ExampleNote_pkey|PRIMARY KEY (id)",
  "constraint|_prisma_migrations|_prisma_migrations_pkey|PRIMARY KEY (id)",
  'index|CREATE INDEX "ExampleNote_createdAt_id_idx" ON public."ExampleNote" USING btree ("createdAt" DESC, id DESC)',
  'index|CREATE UNIQUE INDEX "ExampleNote_pkey" ON public."ExampleNote" USING btree (id)',
  "index|CREATE UNIQUE INDEX _prisma_migrations_pkey ON public._prisma_migrations USING btree (id)",
].sort();

async function verifyInitialSchema(client: pg.Client) {
  const { rows } = await client.query<{ definition: string }>(`
    WITH public_relations AS (
      SELECT * FROM pg_catalog.pg_class WHERE relnamespace = 'public'::regnamespace
    )
    SELECT concat_ws('|', 'relation', relname, relkind, relpersistence) AS definition
      FROM public_relations
    UNION ALL
    SELECT concat_ws('|', 'column', r.relname, a.attname, format_type(a.atttypid, a.atttypmod),
      a.attnotnull::text, coalesce(pg_get_expr(d.adbin, d.adrelid), ''), a.attgenerated)
      FROM public_relations r
      JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = r.oid AND d.adnum = a.attnum
      WHERE r.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT concat_ws('|', 'constraint', r.relname, c.conname, pg_get_constraintdef(c.oid, true))
      FROM public_relations r JOIN pg_catalog.pg_constraint c ON c.conrelid = r.oid
      WHERE c.contype <> 'n'
    UNION ALL
    SELECT concat_ws('|', 'index', pg_get_indexdef(i.indexrelid))
      FROM public_relations r JOIN pg_catalog.pg_index i ON i.indrelid = r.oid
      WHERE i.indisvalid AND i.indisready
    UNION ALL
    SELECT 'unexpected schema objects'
      WHERE EXISTS (
        SELECT FROM pg_catalog.pg_namespace
        WHERE nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema', 'public')
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_type t WHERE t.typnamespace = 'public'::regnamespace
          AND NOT EXISTS (SELECT FROM public_relations r WHERE r.reltype IN (t.oid, t.typelem))
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql'
      ) OR EXISTS (
        SELECT FROM public_relations r
        WHERE r.relhasrules OR r.relhastriggers OR r.relrowsecurity OR r.relispartition
      )
  `);
  const observed = rows.map(({ definition }) => definition).sort();
  if (
    observed.length !== initialSchema.length ||
    observed.some((definition, index) => definition !== initialSchema[index])
  ) {
    throw new DatabaseTargetError(
      "The test database schema does not match its reviewed migration history.",
    );
  }
}

export function parseDatabaseCommand(args: string[]) {
  const [command, target, nameFlag, name] = args;
  if (
    command === "migrate:dev" &&
    args.length === 4 &&
    target === "--target=development" &&
    nameFlag === "--name" &&
    /^[a-z][a-z0-9_]{0,48}$/.exec(name)?.[0] === name
  ) {
    return {
      kind: "development",
      arguments: ["migrate", "dev", "--create-only", "--name", name],
      command,
    } as const;
  }
  if (
    (command === "migrate:deploy" || command === "seed") &&
    args.length === 2 &&
    (target === "--target=development" || target === "--target=test")
  ) {
    return {
      kind: target === "--target=test" ? "test" : "development",
      arguments: command === "seed" ? ["db", "seed"] : ["migrate", "deploy"],
      command,
    } as const;
  }

  throw new DatabaseTargetError(
    "Use migrate:dev --target=development --name <name>, or migrate:deploy/seed --target=development or --target=test.",
  );
}

async function inspectMigrationState(client: pg.Client) {
  const {
    rows: [state],
  } = await client.query<{
    has_history: boolean;
    has_objects: boolean;
  }>(`
    SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS has_history,
      (EXISTS (
        SELECT FROM pg_catalog.pg_class AS c
        JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_namespace
        WHERE nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema', 'public')
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace
      ) OR EXISTS (
        SELECT FROM pg_catalog.pg_type WHERE typnamespace = 'public'::regnamespace
      )) AS has_objects
  `);
  return state;
}

async function verifyTestMigrationHistory(client: pg.Client) {
  const state = await inspectMigrationState(client);
  if (!state.has_history) {
    if (state.has_objects) {
      throw new DatabaseTargetError(
        "The test database has objects without migration history.",
      );
    }
    return;
  }

  const history = await client.query<{
    migration_name: string;
    checksum: string;
    finished: boolean;
  }>(`
    SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished
    FROM public._prisma_migrations ORDER BY started_at, id
  `);
  if (history.rows.length === 0) {
    throw new DatabaseTargetError("The test migration history is empty.");
  }
  const known = (await readdir(migrations, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const [index, migration] of history.rows.entries()) {
    if (!migration.finished || known[index] !== migration.migration_name) {
      throw new DatabaseTargetError(
        "The test database has unexpected migration history.",
      );
    }
    const sql = await readFile(
      new URL(`${migration.migration_name}/migration.sql`, migrations),
    ).catch(() => {
      throw new DatabaseTargetError(
        "The test database has unknown migrations.",
      );
    });
    if (createHash("sha256").update(sql).digest("hex") !== migration.checksum) {
      throw new DatabaseTargetError(
        "The test migration checksum does not match the reviewed SQL.",
      );
    }
  }
  if (
    history.rows.length !== 1 ||
    history.rows[0].migration_name !== initialMigration
  ) {
    throw new DatabaseTargetError(
      "The test database has no schema check for its applied migration history.",
    );
  }
  await verifyInitialSchema(client);
}

async function main() {
  const selected = parseDatabaseCommand(process.argv.slice(2));
  loadEnvironment({ path: fileURLToPath(new URL(".env", root)), quiet: true });
  const target = selectDatabaseTarget(selected.kind, process.env);
  const shadow =
    selected.command === "migrate:dev"
      ? selectDatabaseTarget("shadow", process.env)
      : undefined;
  if (shadow) {
    await withVerifiedDatabaseTarget(shadow, async (client) => {
      if ((await inspectMigrationState(client)).has_objects) {
        throw new DatabaseTargetError(
          "Use a fresh disposable shadow database without existing objects.",
        );
      }
    });
  }
  await withVerifiedDatabaseTarget(target, async (client) => {
    if (target.kind === "test") {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL search_path = pg_catalog");
      await verifyTestMigrationHistory(client);
    }
  });

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^PG|^PRISMA_|^DOTENV_CONFIG_/.test(key),
    ),
  );
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("prisma/build/index.js")),
      ...selected.arguments,
      "--config",
      "prisma.config.ts",
    ],
    {
      cwd: fileURLToPath(root),
      env: {
        ...env,
        DATABASE_URL: target.url,
        SHADOW_DATABASE_URL: shadow?.url ?? "",
        BLUEPRINT_SEED_TARGET: selected.kind,
        DOTENV_CONFIG_PATH: devNull,
        DOTENV_CONFIG_QUIET: "true",
      },
      stdio: "ignore",
      timeout: target.kind === "test" ? 10_000 : undefined,
      killSignal: "SIGKILL",
    },
  );
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    process.stderr.write(
      `Could not complete ${selected.command}. Check the selected target, privileges and migration history.\n`,
    );
    return;
  }
  process.stdout.write(
    `Completed ${selected.command} for the ${selected.kind} target.\n`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message =
      error instanceof DatabaseTargetError
        ? error.message
        : "Could not verify or prepare the database operation.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
