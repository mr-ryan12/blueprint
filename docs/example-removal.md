# Remove the notes example

Work through the [starter setup](../README.md#run-the-starter) in a clean disposable copy first. Use separate disposable PostgreSQL databases and roles for removal rehearsal, a shadow if you need one, and any integration or browser tests. Before a database operation, confirm the loopback address, port, database name, login and session role, ownership, and PostgreSQL version. Confirm the schema and migration history match the path you intend to follow. Stop if the target or history is uncertain. Keep credentials and database backups outside the repository.

Before removal, check that the built home and `/healthz` work, the production default rejects direct notes reads and mutations, and explicitly enabling notes allows a synthetic create, reload and delete. Use a separate migrated fixture for this exercise if your removal target must remain pristine.

Choose the database path based on **every environment that uses the migration history**:

- **Never deployed.** Use the empty baseline only if the original migration has never been applied to an environment that needs to survive. Your removal rehearsal needs an explicitly disposable database with no application objects or migration history.
- **History already applied.** Preserve the original migration files byte for byte, including the provider lock. Rehearse a forward migration on an independent populated fixture that has that same applied history. A production migration requires the separate, authorized migration process described in [architecture](architecture.md#infrastructure-and-deployment).

## Remove the application slice

1. Delete `app/features/example-notes/`, `app/routes/notes.tsx`, and `app/lib/example-availability.server.ts`. Remove the notes route from `app/routes.ts`. In `app/routes/home.tsx`, remove the notes link, `Link` import, feature loader, and loader prop. Keep the home metadata, `main` landmark, heading, and intro. Keep both health routes and the shared database, request, and server infrastructure.
2. Remove `EXAMPLE_NOTES_ENABLED` from your local settings, `.env.example`, the environment schema and guidance in `app/lib/env.server.ts`, and the returned settings object. Keep `APP_ORIGIN` and the rest of startup validation.
3. Delete `prisma/seed.ts`, remove the seed entry in `prisma.config.ts` and the `db:seed` script in `package.json`. In `scripts/db.ts`, remove the `seed` argument branch, its usage text, and `BLUEPRINT_SEED_TARGET` from the child environment. Keep the database target and privilege checks. Delete only the `ExampleNote` model in `prisma/schema.prisma`, keeping the generator and datasource. If you have applied history, save an unchanged copy of the schema outside the repository **before** deleting the model.
4. Remove the notes unit files `tests/unit/notes-request.test.ts` and `tests/unit/notes-validation.test.ts`, and the notes component file `tests/component/notes.test.tsx`. Adapt `tests/unit/bootstrap.test.ts` and `tests/unit/request-context.test.ts` to omit the feature flag while retaining startup and request-context checks. In `tests/unit/db-target.test.ts`, remove the success assertion for the seed command. In `tests/component/home.test.tsx`, render the home without loader props, keep its landmark and text assertions, and delete its notes navigation test.
5. Delete `tests/integration/database.test.ts` and `tests/integration/database-fixture.ts`. Both support the notes lifecycle. Remove the corresponding Vitest project from `vitest.config.ts` and the `test:integration` script. Keep the unit and component projects.
6. Delete `tests/e2e/notes.spec.ts`, `scripts/test-server.ts`, and `tests/unit/test-server.test.ts`. Remove the `start:test` script. Make `playwright.config.ts` re-export the default from `./playwright.shell.config` so both `test:e2e` and `test:e2e:shell` still run the shell suite. Remove the notes flag from the shell configuration. In `tests/e2e/shell.spec.ts`, remove the notes link and forged notes request assertions from the health test. Keep its home, liveness and readiness assertions and the other shell tests.
7. Remove notes-specific setup, seed, test and toggle instructions from your copy’s README. In `.github/workflows/quality.yml`, replace the database integration and full Chromium step with the following two steps. Delete `.github/scripts/quality-postgres.sh` and update the README’s CI description to match. Keep `Quality` and `quality`, the earlier quality steps including `yarn test`, and the production build. Reusable UI primitives and application tooling can stay.

   ```yaml
   - name: Install paired Chromium
     run: yarn playwright install --with-deps chromium
   - name: Run Chromium against the built shell
     run: yarn test:e2e:shell
   ```

## Take the empty baseline for a never-deployed copy

Remove `prisma/migrations/20261127000000_init_example_note/` and keep `prisma/migrations/migration_lock.toml`. With zero models, there is no application SQL to apply. Leave the new baseline free of application relations.

In your copy of `scripts/db-migration-state.ts`, remove the original migration name, hard-coded schema definitions, schema comparison, applied-history checksum logic, and the browser-only `requireApplied` option. Keep the object inventory and read-only test preflight, and make that preflight reject any existing history or application objects. Keep the dedicated target validation and development/shadow checks. Update the test preflight with the expected history and schema when the project adds its own migrations.

Check the empty database and, if exercising the deploy entry point, run `yarn db:migrate:deploy --target=test` only with the isolated empty fixture selected by `DB_TEST_TARGET` and `TEST_DATABASE_URL` and a separate `DB_DEVELOPMENT_TARGET`. Verify again that the database has zero application relations. The deploy can create an empty Prisma history table. Use a new pristine fixture for a fresh-path rerun. Never use this path to reset a database or remove deployed history.

## Add a forward migration when history has been applied

1. Stop the old application and other writes to the example. Confirm the expected finished migration and checksum, note count, and absence of unexpected schema objects or pending migrations. Back up the database before removal. Set `private_backup` to a private path outside the repository. Set the source port, login and database to the verified populated fixture, and the restore port, login and database to a separate verified empty disposable target. Use private credentials scoped to each command.

   ```sh
   pg_dump --host 127.0.0.1 --port "$source_port" --username "$source_role" \
     --dbname "$source_database" --format=custom --file "$private_backup"
   pg_restore --host 127.0.0.1 --port "$restore_port" --username "$restore_role" \
     --dbname "$restore_database" --no-owner --exit-on-error "$private_backup"
   ```

   Compare the source and restore, including the notes and migration history. Retain a copy of the applied migrations and a recovery plan.

2. Preserve `prisma/migrations/20261127000000_init_example_note/migration.sql`. With `$previous_schema` set to the saved original schema, generate the SQL from the two schema files in a clean source copy without database settings:

   ```sh
   yarn prisma migrate diff --from-schema "$previous_schema" \
     --to-schema prisma/schema.prisma --script --config prisma.config.ts
   ```

   This works without a database connection or shadow database. The guarded `migrate:dev` wrapper runs Prisma noninteractively and can refuse changes that require a data-loss confirmation. Use the schema diff to draft the removal.

3. Review the generated SQL against the preserved migration and the populated fixture. Create a new timestamped directory under `prisma/migrations/` whose name sorts after the initial migration and ends in `_remove_example_note`. Put the reviewed SQL in its `migration.sql`. For the unmodified starter, qualify the generated table name and wrap the single drop in a transaction:

   ```sql
   BEGIN;

   DROP TABLE "public"."ExampleNote";

   COMMIT;
   ```

   Dropping the table permanently removes all note rows and the table’s indexes and constraints. Stop if dependencies or the observed schema call for anything beyond that single drop. Never add `CASCADE` to force removal. Restoring the old code cannot recover the rows. Recovery requires the verified backup and a compatible application revision.

4. In your copy of `scripts/db-migration-state.ts`, extend the test-history guard for the reviewed forward migration. Keep the target, ordered migration-name, finished-state, checksum, and schema-object checks. Accept exactly two applied states. The original migration alone must match the complete original schema. The original followed by the exact new migration directory name must match only the existing `_prisma_migrations` definitions and its primary key. To do this, pass the expected definitions into `verifyInitialSchema` (rename it `verifyReviewedSchema`), and derive the history-only definitions from `initialSchema` by excluding entries for `ExampleNote`. Reject every other applied history or schema.
5. Recheck the fixture identity, original checksum, notes and restore evidence. Set `TEST_DATABASE_URL` and `DB_TEST_TARGET` to the populated fixture and use a distinct `DB_DEVELOPMENT_TARGET` comparison identity. Run `yarn db:migrate:deploy --target=test`. Confirm the original and forward migrations are recorded once each as finished, with their reviewed checksums. Confirm only Prisma’s history table and index remain in `public`. Run the same guarded deploy again against the same fixture and confirm history and schema are identical. Keep the test credential scoped to this fixture.

## Verify the blank starter

Regenerate from a clean copy or remove stale generated Prisma, route-type and build outputs from your copy. With neither a `.env` nor injected database settings, run:

```sh
yarn db:generate
yarn typecheck
yarn lint
yarn format:check
yarn test
yarn build
yarn playwright install chromium
yarn test:e2e --list
yarn test:e2e:shell
```

Client generation for the zero-model schema uses the normal script without `--require-models`. Confirm `yarn test` executes both unit and component cases, and the browser listing and Chromium execution select the shell cases. The updated `quality` check runs those same suites and provisions paired Chromium on its Linux runner.

Inject the URL of the isolated database with zero application relations and start the built app with `yarn start`. Check that `/` shows the Blueprint heading in the main landmark without notes navigation, `/notes` returns 404, and `/healthz` and `/readyz` return uncached 200 responses. A database with only Prisma’s applied migration history also meets the empty application schema check. Stop the app and the disposable cluster after the rehearsal.
