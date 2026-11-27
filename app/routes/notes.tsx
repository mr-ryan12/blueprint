import { requireExampleNotes } from "../lib/example-availability.server";
import type { Route } from "./+types/notes";

export function loader({ context }: Route.LoaderArgs) {
  requireExampleNotes(context.requestContext.settings);
  return null;
}

export function action({ context }: Route.ActionArgs) {
  requireExampleNotes(context.requestContext.settings);
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}

export default function Notes() {
  return (
    <main>
      <h1>Example notes</h1>
    </main>
  );
}
