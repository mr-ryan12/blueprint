import { data } from "react-router";
import { readNoteMutation } from "../features/example-notes/notes-request.server";
import {
  createNote,
  deleteNote,
  listNotes,
} from "../features/example-notes/notes.repository.server";
import { noteContentError } from "../features/example-notes/notes.validation";
import {
  NotesView,
  type NoteMutationFeedback,
} from "../features/example-notes/notes-view";
import { requireExampleNotes } from "../lib/example-availability.server";
import type { Route } from "./+types/notes";

export const meta: Route.MetaFunction = () => [
  { title: "Example notes | Blueprint" },
];

const noStore = { "Cache-Control": "no-store" };
export const headers: Route.HeadersFunction = ({
  errorHeaders,
  actionHeaders,
}) => {
  const responseHeaders = new Headers(noStore);
  for (const name of ["Allow", "Connection"]) {
    const value = errorHeaders?.get(name) ?? actionHeaders.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  return responseHeaders;
};

export async function loader({ context }: Route.LoaderArgs) {
  const { requestContext, database } = context;
  requireExampleNotes(requestContext.settings);

  try {
    const notes = await listNotes(database);
    return data(
      notes.map(({ id, content }) => ({ id, content })),
      {
        headers: noStore,
      },
    );
  } catch (error) {
    requestContext.reportUnexpectedError(error, "router");
    return data(null, { status: 503, headers: noStore });
  }
}

export async function action({ request, context }: Route.ActionArgs) {
  const { requestContext, database } = context;
  requireExampleNotes(requestContext.settings);

  const mutation = await readNoteMutation(
    request,
    requestContext.settings.trustedOrigin,
  );
  if (mutation.kind === "rejected") {
    const headers = new Headers(noStore);
    if (mutation.status === 405) headers.set("Allow", "GET, HEAD, POST");
    headers.set("Connection", "close");
    throw new Response(null, { status: mutation.status, headers });
  }
  if (mutation.kind === "invalid") {
    throw new Response(null, { status: 400, headers: noStore });
  }

  function feedback(result: NoteMutationFeedback, status = 200) {
    return data(result, { status, headers: noStore });
  }

  if (mutation.kind === "invalid-content") {
    return feedback(
      {
        kind: "invalid-content",
        content: mutation.content,
        message: noteContentError,
      },
      400,
    );
  }

  if (mutation.kind === "create") {
    try {
      await createNote(database, mutation.content);
      return feedback({ kind: "created", message: "Note added." }, 201);
    } catch (error) {
      requestContext.reportUnexpectedError(error, "router");
      return feedback(
        {
          kind: "create-failed",
          content: mutation.content,
          message:
            "Could not confirm the note was added. Refresh the notes before trying again.",
        },
        503,
      );
    }
  }

  const { id } = mutation;
  try {
    const deleted = await deleteNote(database, id);
    return feedback({
      kind: deleted ? "deleted" : "missing",
      id,
      message: deleted ? "Note deleted." : "That note is already gone.",
    });
  } catch (error) {
    requestContext.reportUnexpectedError(error, "router");
    return feedback(
      {
        kind: "delete-failed",
        id,
        message:
          "Could not confirm deletion. Refresh the notes or try deleting again.",
      },
      503,
    );
  }
}

export default function Notes({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return <NotesView notes={loaderData} actionData={actionData} />;
}
