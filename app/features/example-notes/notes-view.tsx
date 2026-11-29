import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { noteContentError, noteRequestByteLimit } from "./notes.validation";

interface PublicNote {
  id: string;
  content: string;
}

type CreateFeedback =
  | { kind: "created"; message: string }
  | {
      kind: "create-failed" | "invalid-content";
      content: string;
      message: string;
    };

type DeleteFeedback = {
  kind: "deleted" | "missing" | "delete-failed";
  id: string;
  message: string;
};

export type NoteMutationFeedback = CreateFeedback | DeleteFeedback;

type ComposerFocus = Pick<HTMLInputElement, "focus">;

function CreateNoteForm({
  focusRef,
  actionData,
}: {
  focusRef: RefObject<ComposerFocus | null>;
  actionData?: CreateFeedback;
}) {
  const input = useRef<HTMLInputElement>(null);
  const fetcher = useFetcher<CreateFeedback>();
  const { state, data } = fetcher;
  const pending = state !== "idle";
  const initialContent =
    actionData && "content" in actionData ? actionData.content : "";
  const [edited, setEdited] = useState(false);
  const [oversized, setOversized] = useState(false);
  const feedback = pending || edited ? undefined : (data ?? actionData);
  const invalid = oversized || feedback?.kind === "invalid-content";

  useImperativeHandle(
    focusRef,
    () => ({
      focus: () => input.current?.focus(),
    }),
    [],
  );

  useEffect(() => {
    if (state !== "idle" || data === undefined) return;
    const field = input.current;
    if (field === null) return;
    if (data.kind === "created") field.value = "";
    if (data.kind === "invalid-content") field.focus();
  }, [state, data, input]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (pending) {
      event.preventDefault();
      return;
    }
    const content = input.current?.value ?? "";
    const size = new URLSearchParams({ intent: "create", content }).toString()
      .length;
    if (size > noteRequestByteLimit) {
      event.preventDefault();
      setOversized(true);
      input.current?.focus();
      return;
    }
    setOversized(false);
    setEdited(false);
  }

  return (
    <fetcher.Form
      action="/notes"
      method="post"
      className="grid gap-3"
      noValidate
      onSubmit={handleSubmit}
    >
      <input type="hidden" name="intent" value="create" />
      <Label htmlFor="note-content" className="text-base leading-normal">
        Note text
      </Label>
      <Input
        ref={input}
        name="content"
        type="text"
        id="note-content"
        className="h-auto min-h-11 bg-background py-2 md:text-base"
        defaultValue={initialContent}
        required
        readOnly={pending}
        aria-describedby={invalid ? "note-hint note-result" : "note-hint"}
        aria-invalid={invalid || undefined}
        onChange={() => {
          setOversized(false);
          setEdited(true);
        }}
      />
      <p id="note-hint" className="text-sm text-muted-foreground">
        Use up to 500 characters.
      </p>
      <Button
        type="submit"
        aria-disabled={pending || undefined}
        className="h-auto min-h-11 justify-self-start whitespace-normal py-2"
      >
        {pending ? "Adding note…" : "Add note"}
      </Button>
      <p
        id="note-result"
        aria-live="polite"
        className={
          invalid || feedback?.kind === "create-failed"
            ? "text-destructive"
            : undefined
        }
      >
        {pending
          ? "Adding note…"
          : oversized
            ? noteContentError
            : feedback?.message}
      </p>
    </fetcher.Form>
  );
}

function NoteRow({
  note,
  visible,
  onStart,
  onComplete,
}: {
  note: PublicNote;
  visible: boolean;
  onStart(note: PublicNote): void;
  onComplete(note: PublicNote, feedback: DeleteFeedback): void;
}) {
  const fetcher = useFetcher<DeleteFeedback>();
  const { state, data } = fetcher;
  const pending = state !== "idle";
  const handled = useRef<DeleteFeedback | undefined>(undefined);

  useEffect(() => {
    if (state === "idle" && data && handled.current !== data) {
      handled.current = data;
      onComplete(note, data);
    }
  }, [state, data, note, onComplete]);

  if (!visible) return null;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (pending) {
      event.preventDefault();
      return;
    }
    onStart(note);
  }

  return (
    <li className="grid items-start gap-3 rounded-lg border border-input/40 bg-background p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-4">
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {note.content}
      </p>
      <fetcher.Form method="post" action="/notes" onSubmit={handleSubmit}>
        <input type="hidden" name="intent" value="delete" />
        <input type="hidden" name="id" value={note.id} />
        <Button
          type="submit"
          variant="outline"
          className="h-auto min-h-11 whitespace-normal py-2"
          aria-disabled={pending || undefined}
          aria-label={`${pending ? "Deleting note" : "Delete note"} “${Array.from(note.content).slice(0, 60).join("")}”`}
        >
          {pending ? "Deleting note…" : "Delete note"}
        </Button>
      </fetcher.Form>
      <p role="status" className="sr-only">
        {pending ? "Deleting note…" : ""}
      </p>
    </li>
  );
}

export function NotesView({
  notes,
  actionData,
}: {
  notes: PublicNote[] | null;
  actionData?: NoteMutationFeedback;
}) {
  const composerFocus = useRef<ComposerFocus>(null);
  const revalidator = useRevalidator();
  const refreshing = revalidator.state !== "idle";
  const [activeDeletes, setActiveDeletes] = useState<PublicNote[]>([]);
  const [deleteFeedback, setDeleteFeedback] = useState<
    DeleteFeedback | undefined
  >();
  const visibleNotes = notes ?? [];
  const visibleIds = new Set(visibleNotes.map(({ id }) => id));
  // Keep each in-flight fetcher mounted until its response and revalidation settle.
  const rows = [
    ...visibleNotes,
    ...activeDeletes.filter(({ id }) => !visibleIds.has(id)),
  ];
  const createData =
    actionData && !("id" in actionData) ? actionData : undefined;
  const deleteData =
    deleteFeedback ??
    (actionData && "id" in actionData ? actionData : undefined);
  const focusOwner = useRef<{ id: string; element: Element } | undefined>(
    undefined,
  );

  function startDelete(note: PublicNote) {
    setActiveDeletes((active) => [
      ...active.filter(({ id }) => id !== note.id),
      note,
    ]);
    setDeleteFeedback(undefined);
    const element = document.activeElement;
    if (element && element !== document.body)
      focusOwner.current = { id: note.id, element };
  }

  function completeDelete(note: PublicNote, feedback: DeleteFeedback) {
    setActiveDeletes((active) => active.filter(({ id }) => id !== note.id));
    setDeleteFeedback(feedback);
    const owner = focusOwner.current;
    if (owner?.id === note.id) {
      focusOwner.current = undefined;
      if (
        feedback.kind !== "delete-failed" &&
        (document.activeElement === document.body ||
          document.activeElement === owner.element)
      ) {
        composerFocus.current?.focus();
      }
    }
  }

  return (
    <main className="grid gap-6">
      <header className="grid gap-3">
        <Link to="/" className="w-fit">
          Blueprint home
        </Link>
        <h1>Example notes</h1>
        <p className="rounded-lg bg-accent p-4 text-accent-foreground">
          These notes are public. Anyone can read, add, or delete them. Keep
          personal and private information out of the example.
        </p>
      </header>
      <section
        aria-label="Add a note"
        className="rounded-xl border border-input/40 bg-background p-4 sm:p-6"
      >
        <CreateNoteForm focusRef={composerFocus} actionData={createData} />
      </section>
      <section aria-labelledby="shared-notes-heading" className="grid gap-3">
        <h2 id="shared-notes-heading" className="text-xl font-semibold">
          Shared notes
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={refreshing}
            onClick={() => void revalidator.revalidate()}
            className="h-auto min-h-11 whitespace-normal py-2"
          >
            {refreshing ? "Refreshing notes…" : "Refresh notes"}
          </Button>
          <p
            role="status"
            className={
              deleteData?.kind === "delete-failed"
                ? "text-destructive"
                : undefined
            }
          >
            {deleteData?.message}
          </p>
        </div>
        {notes === null ? (
          <p role="alert" className="text-destructive">
            Could not load notes. Refresh to try again.
          </p>
        ) : notes.length === 0 ? (
          <p>No notes yet. Add the first shared note.</p>
        ) : null}
        <ul aria-label="Shared notes" className="grid gap-3">
          {rows.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              visible={visibleIds.has(note.id)}
              onStart={startDelete}
              onComplete={completeDelete}
            />
          ))}
        </ul>
      </section>
    </main>
  );
}
