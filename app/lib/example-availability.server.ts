import type { AppSettings } from "./env.server";

export function requireExampleNotes(settings: AppSettings) {
  if (!settings.exampleNotesEnabled) {
    throw new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
