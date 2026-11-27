import type { Database } from "../../lib/db.server";

export const noteContentLimit = 500;
export const noteListLimit = 50;

export function listNotes(database: Database) {
  return database.exampleNote.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: noteListLimit,
  });
}

export function createNote(database: Database, content: string) {
  return database.exampleNote.create({ data: { content } });
}

export async function deleteNote(database: Database, id: string) {
  const result = await database.exampleNote.deleteMany({ where: { id } });
  return result.count === 1;
}
