import type pg from "pg";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  createNote,
  deleteNote,
  listNotes,
  noteContentLimit,
  noteListLimit,
} from "../../app/features/example-notes/notes.repository.server";
import { createDatabase } from "../../app/lib/db.server";
import {
  selectDatabaseTarget,
  withVerifiedDatabaseTarget,
} from "../../app/lib/db-target.server";
import { exampleSeedId } from "../../prisma/seed";
import {
  migrationHistory,
  publicRelations,
  runDatabaseCommand,
  withBuiltShell,
  withFixtureNotes,
} from "./database-fixture";

async function withUnrelatedTable(
  client: pg.Client,
  check: () => Promise<void>,
) {
  await client.query(
    "CREATE TABLE public._blueprint_t5_unrelated (marker text NOT NULL)",
  );
  try {
    await client.query(
      "INSERT INTO public._blueprint_t5_unrelated VALUES ($1)",
      ["synthetic sentinel"],
    );
    await check();
    expect(
      (await client.query("SELECT marker FROM public._blueprint_t5_unrelated"))
        .rows,
    ).toEqual([{ marker: "synthetic sentinel" }]);
  } finally {
    await client.query("DROP TABLE public._blueprint_t5_unrelated");
  }
}

it("migrates and exercises the notes data lifecycle on a fresh isolated database", async () => {
  const target = selectDatabaseTarget("test", process.env);
  await withVerifiedDatabaseTarget(target, async (client) => {
    const {
      rows: [lock],
    } = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(80571, 5) AS acquired",
    );
    if (!lock.acquired)
      throw new Error("Another integration run owns this database.");
    expect(await publicRelations(client)).toEqual([]);

    await withUnrelatedTable(client, async () => {
      expect(runDatabaseCommand("migrate:deploy")).toMatchObject({
        status: 1,
        stderr: "The test database has objects without migration history.\n",
      });
      expect(await publicRelations(client)).toEqual([
        "_blueprint_t5_unrelated",
      ]);
    });

    await withBuiltShell(target, async (origin) => {
      const response = await fetch(origin, {
        signal: AbortSignal.timeout(2_000),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Blueprint");
      expect(await publicRelations(client)).toEqual([]);
      const { rows } = await client.query(`
        SELECT pid FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
      `);
      expect(rows).toEqual([]);
    });
    expect(await publicRelations(client)).toEqual([]);
    expect(runDatabaseCommand("migrate:deploy")).toMatchObject({
      status: 0,
      stderr: "",
    });
    const applied = await migrationHistory(client);
    expect(applied).toMatchObject([
      {
        migration_name: "20261127000000_init_example_note",
        finished_at: expect.any(Date),
        rolled_back_at: null,
        applied_steps_count: 1,
      },
    ]);

    const database = createDatabase(target.url, () => {});
    try {
      expect(await listNotes(database)).toEqual([]);
      await withFixtureNotes(database, async (own) => {
        const marker = await createNote(
          database,
          "Keep this marker across deploys",
        );
        own(marker.id);
        expect(marker.createdAt).toBeInstanceOf(Date);
        expect(marker.id).toMatch(/^[0-9a-f-]{36}$/);

        async function expectSchemaRefusal() {
          for (const command of ["migrate:deploy", "seed"] as const) {
            expect(runDatabaseCommand(command)).toMatchObject({
              status: 1,
              stderr:
                "The test database schema does not match its reviewed migration history.\n",
            });
            expect(await migrationHistory(client)).toEqual(applied);
            expect(await listNotes(database)).toEqual([marker]);
          }
        }

        await withUnrelatedTable(client, async () => {
          await expectSchemaRefusal();
        });

        await client.query(
          'ALTER TABLE public."ExampleNote" ALTER COLUMN "content" DROP NOT NULL',
        );
        try {
          await expectSchemaRefusal();
        } finally {
          await client.query(
            'ALTER TABLE public."ExampleNote" ALTER COLUMN "content" SET NOT NULL',
          );
        }

        await client.query('ALTER TABLE public."ExampleNote" SET UNLOGGED');
        try {
          await expectSchemaRefusal();
        } finally {
          await client.query('ALTER TABLE public."ExampleNote" SET LOGGED');
        }

        expect(runDatabaseCommand("migrate:deploy")).toMatchObject({
          status: 0,
          stderr: "",
        });
        expect(await migrationHistory(client)).toEqual(applied);
        expect(await listNotes(database)).toEqual([marker]);

        const insert =
          'INSERT INTO public."ExampleNote" ("content") VALUES ($1)';
        await expect(client.query(insert, [""])).rejects.toMatchObject({
          code: "23514",
        });
        await expect(client.query(insert, [" \t\n"])).rejects.toMatchObject({
          code: "23514",
        });
        await expect(
          client.query(insert, ["a".repeat(noteContentLimit + 1)]),
        ).rejects.toMatchObject({ code: "22001" });
        await expect(client.query(insert, [null])).rejects.toMatchObject({
          code: "23502",
        });
        const bound = await createNote(database, "😀".repeat(noteContentLimit));
        own(bound.id);
        expect(Array.from(bound.content)).toHaveLength(noteContentLimit);
        await expect(deleteNote(database, bound.id)).resolves.toBe(true);
        await expect(deleteNote(database, bound.id)).resolves.toBe(false);

        const ties = Array.from({ length: noteListLimit + 3 }, () => {
          const id = randomUUID();
          own(id);
          return {
            id,
            content: "<p>Stored as text</p>",
            createdAt: new Date("2099-01-01T00:00:00Z"),
          };
        });
        await database.exampleNote.createMany({ data: ties });
        const expected = ties
          .map(({ id }) => id)
          .sort()
          .reverse()
          .slice(0, noteListLimit);
        expect((await listNotes(database)).map(({ id }) => id)).toEqual(
          expected,
        );
        expect((await listNotes(database)).map(({ id }) => id)).toEqual(
          expected,
        );

        // Keep one run active while another run unwinds its injected failure.
        const survivor = randomUUID();
        const failedRow = randomUUID();
        const failure = new Error("synthetic failure after create");
        await withFixtureNotes(database, async (ownSurvivor) => {
          ownSurvivor(survivor);
          await database.exampleNote.create({
            data: { id: survivor, content: "survivor" },
          });
          await expect(
            withFixtureNotes(database, async (ownFailed) => {
              ownFailed(failedRow);
              await database.exampleNote.create({
                data: { id: failedRow, content: "failure fixture" },
              });
              throw failure;
            }),
          ).rejects.toBe(failure);
          expect(
            await database.exampleNote.findUnique({ where: { id: survivor } }),
          ).toMatchObject({ id: survivor });
          expect(
            await database.exampleNote.findUnique({ where: { id: failedRow } }),
          ).toBeNull();
        });
        expect(
          await database.exampleNote.findUnique({ where: { id: survivor } }),
        ).toBeNull();
        expect(
          await database.exampleNote.findUnique({ where: { id: marker.id } }),
        ).not.toBeNull();

        expect(
          await database.exampleNote.findUnique({
            where: { id: exampleSeedId },
          }),
        ).toBeNull();
        own(exampleSeedId);
        expect(runDatabaseCommand("seed")).toMatchObject({
          status: 0,
          stderr: "",
        });
        const seeded = await database.exampleNote.findUniqueOrThrow({
          where: { id: exampleSeedId },
        });
        expect(seeded.content).toContain("Blueprint");
        expect(runDatabaseCommand("seed")).toMatchObject({
          status: 0,
          stderr: "",
        });
        expect(
          await database.exampleNote.findUnique({
            where: { id: exampleSeedId },
          }),
        ).toEqual(seeded);
      });
      expect(await listNotes(database)).toEqual([]);
      expect(await migrationHistory(client)).toEqual(applied);
    } finally {
      await database.$disconnect();
    }
  });
});
