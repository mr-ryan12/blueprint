import type pg from "pg";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  createNote,
  deleteNote,
  listNotes,
  noteListLimit,
} from "../../app/features/example-notes/notes.repository.server";
import {
  noteContentError,
  noteContentLimit,
} from "../../app/features/example-notes/notes.validation";
import { createDatabase, type Database } from "../../app/lib/db.server";
import {
  selectDatabaseTarget,
  type DatabaseTarget,
  withVerifiedDatabaseTarget,
} from "../../app/lib/db-target.server";
import { exampleSeedId } from "../../prisma/seed";
import { inspectMigrationState } from "../../scripts/db-migration-state";
import {
  migrationHistory,
  publicRelations,
  runDatabaseCommand,
  postWithoutFinishingUpload,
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

async function withUnrelatedCollation(
  client: pg.Client,
  check: () => Promise<void>,
) {
  await client.query(
    'CREATE COLLATION public._blueprint_t5_review_order FROM pg_catalog."C"',
  );
  try {
    await check();
    const { rows } = await client.query(`
      SELECT to_regcollation('public._blueprint_t5_review_order') IS NOT NULL AS present
    `);
    expect(rows).toEqual([{ present: true }]);
  } finally {
    await client.query("DROP COLLATION public._blueprint_t5_review_order");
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
    const state = await inspectMigrationState(client);
    if (state.has_objects || state.has_history) {
      throw new Error("Use a pristine disposable integration database.");
    }

    await withUnrelatedTable(client, async () => {
      expect(runDatabaseCommand("migrate:deploy")).toMatchObject({
        status: 1,
        stderr: "The test database has objects without migration history.\n",
      });
      expect(await publicRelations(client)).toEqual([
        "_blueprint_t5_unrelated",
      ]);
    });

    await withUnrelatedCollation(client, async () => {
      expect(await inspectMigrationState(client)).toEqual({
        has_history: false,
        has_objects: true,
      });
      expect(runDatabaseCommand("migrate:deploy")).toMatchObject({
        status: 1,
        stderr: "The test database has objects without migration history.\n",
      });
      expect(await publicRelations(client)).toEqual([]);
    });

    await withBuiltShell(target, "127.0.0.1", async (origin) => {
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

      const unavailable = await fetch(`${origin}/notes`, {
        signal: AbortSignal.timeout(4_000),
      });
      expect(unavailable.status).toBe(503);
      const page = await unavailable.text();
      expect(page).toContain("Could not load notes");
      expect(page).not.toContain("No notes yet");
      expect(page).not.toMatch(/does not exist|PrismaClient/);

      const createUnavailable = await fetch(`${origin}/notes`, {
        method: "POST",
        headers: { Origin: origin },
        body: new URLSearchParams({
          intent: "create",
          content: "Retain this synthetic draft",
        }),
        signal: AbortSignal.timeout(4_000),
      });
      expect(createUnavailable.status).toBe(503);
      const failedCreate = await createUnavailable.text();
      expect(failedCreate).toContain(
        "Could not confirm the note was added. Refresh the notes before trying again.",
      );
      expect(failedCreate).toContain('value="Retain this synthetic draft"');
      expect(failedCreate).not.toMatch(/does not exist|PrismaClient/);
      expect(await publicRelations(client)).toEqual([]);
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
      await checkNotesHttp(target, database, "127.0.0.1");
      await checkNotesHttp(target, database, "::1");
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
        await withUnrelatedCollation(client, expectSchemaRefusal);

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

async function checkNotesHttp(
  target: DatabaseTarget,
  database: Database,
  host: "127.0.0.1" | "::1",
) {
  await withBuiltShell(target, host, async (origin) => {
    const url = `${origin}/notes`;
    const empty = await fetch(url);
    expect(empty.status).toBe(200);
    expect(await empty.text()).toContain("No notes yet");

    const prefix = `<em>${randomUUID()}</em>`;
    const content = prefix + "😀".repeat(noteContentLimit - prefix.length);
    const valid = new URLSearchParams({ intent: "create", content });
    const marker = `<b>${randomUUID()}</b>`;
    const form = (
      body: URLSearchParams | string,
      requestOrigin: string | null = origin,
      method = "POST",
    ) =>
      fetch(url, {
        method,
        body,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          ...(requestOrigin === null ? {} : { Origin: requestOrigin }),
        },
        signal: AbortSignal.timeout(5_000),
      });
    const cleanup = new Set([
      content,
      marker,
      content + "😀",
      "short " + marker,
    ]);
    try {
      expect((await form(valid)).status).toBe(201);
      const [created] = await listNotes(database);
      expect(created.content).toBe(content);
      const page = await fetch(url);
      expect(page.headers.get("cache-control")).toBe("no-store");
      const html = await page.text();
      expect(html).toContain("&lt;em&gt;");
      expect(html).not.toContain(prefix);

      const short = new URLSearchParams({
        intent: "create",
        content: "short " + marker,
      });
      // React Router rejects an Origin outside its own request URL before dispatch.
      const frameworkRejection = await form(short, "http://localhost:4174");
      expect(frameworkRejection.status).toBe(400);
      expect(await frameworkRejection.text()).toBe("Bad Request");

      const blank = await form(
        new URLSearchParams({ intent: "create", content: "   " }),
      );
      expect(blank.status).toBe(400);
      expect(blank.headers.get("cache-control")).toBe("no-store");
      expect(await blank.text()).toContain(noteContentError);

      const rejected = [
        [await form(short, null), 403],
        [await form(short, `${origin}/`), 403],
        [await form(short, origin, "PUT"), 405],
        [await form(short, origin, "PATCH"), 405],
        [await form("intent=archive&content=anything"), 400],
        [await form("intent=create"), 400],
        [await form("intent=create&content=one&content=two"), 400],
        [await form("intent=create&content=%E9"), 400],
        [await form("intent=delete&id=malformed"), 400],
        [
          await form(
            new URLSearchParams({ intent: "create", content: content + "😀" }),
          ),
          400,
        ],
      ] as const;
      for (const [response, status] of rejected) {
        expect(response.status).toBe(status);
        expect(response.headers.get("cache-control")).toBe("no-store");
        if (status === 405)
          expect(response.headers.get("allow")).toBe("GET, HEAD, POST");
        await response.text();
      }

      const padding = `${short.toString()}&padding=`;
      const contentType = "application/x-www-form-urlencoded";
      for (const endpoint of [url, `${url}.data`]) {
        const declared = await postWithoutFinishingUpload(
          endpoint,
          {
            Origin: origin,
            "Content-Type": contentType,
            "Content-Length": "12000",
          },
          [],
        );
        expect(declared, `declared body at ${endpoint}`).toMatchObject({
          status: 413,
          connection: "close",
        });

        const streamed = await postWithoutFinishingUpload(
          endpoint,
          {
            Origin: origin,
            "Content-Type": contentType,
            "Transfer-Encoding": "chunked",
          },
          [padding, "x".repeat(4_096), "y".repeat(4_096)],
        );
        expect(streamed, `streamed body at ${endpoint}`).toMatchObject({
          status: 413,
          connection: "close",
        });
      }
      expect(await listNotes(database)).toEqual([created]);

      const explicitId = "12345678-1234-1234-1234-123456789abc";
      await database.exampleNote.create({
        data: { id: explicitId, content: marker },
      });
      await fetch(url).then(async (response) =>
        expect(await response.text()).toContain("&lt;b&gt;"),
      );
      const deletion = new URLSearchParams({
        intent: "delete",
        id: explicitId,
      });
      const responses = await Promise.all([form(deletion), form(deletion)]);
      for (const response of responses) expect(response.status).toBe(200);
      const pages = (
        await Promise.all(responses.map((response) => response.text()))
      ).join("\n");
      expect(pages).toContain("Note deleted.");
      expect(pages).toContain("That note is already gone.");
      expect(await listNotes(database)).toEqual([created]);
      const removeCreated = await form(
        new URLSearchParams({ intent: "delete", id: created.id }),
      );
      expect(removeCreated.status).toBe(200);
      expect(await removeCreated.text()).toContain("No notes yet");
    } finally {
      await database.exampleNote.deleteMany({
        where: { content: { in: [...cleanup] } },
      });
    }
  });
  expect(await listNotes(database)).toEqual([]);
}
