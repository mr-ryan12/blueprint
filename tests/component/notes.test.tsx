import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  RouterProvider,
  data,
  useLoaderData,
  type ActionFunction,
} from "react-router";
import { expect, it } from "vitest";
import { NotesView } from "../../app/features/example-notes/notes-view";

type Note = { id: string; content: string };

function renderNotes(readNotes: () => Note[] | null, action: ActionFunction) {
  function RouteView() {
    const notes = useLoaderData<typeof readNotes>();
    return <NotesView notes={notes} />;
  }
  const router = createMemoryRouter(
    [
      {
        path: "/notes",
        loader: readNotes,
        action,
        Component: RouteView,
        HydrateFallback: () => <p>Loading notes</p>,
      },
    ],
    { initialEntries: ["/notes"] },
  );
  render(<RouterProvider router={router} />);
}

it("distinguishes a failed read from a recoverable empty list", async () => {
  let failed = true;
  renderNotes(
    () => (failed ? null : []),
    () => null,
  );
  const user = userEvent.setup();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not load notes",
  );
  expect(screen.queryByText(/No notes yet/)).toBeNull();
  failed = false;
  await user.click(screen.getByRole("button", { name: "Refresh notes" }));
  expect(await screen.findByText(/No notes yet/)).toBeVisible();
});

it("retains input and identifies the field after validation or a failed write", async () => {
  const entered = "draft to keep";
  let validation = true;
  renderNotes(
    () => [],
    async ({ request }) => {
      const form = await request.formData();
      expect(form.get("content")).toBe(entered);
      return validation
        ? data(
            {
              kind: "invalid-content",
              content: entered,
              message: "Enter a valid note.",
            },
            { status: 400 },
          )
        : data(
            {
              kind: "create-failed",
              content: entered,
              message: "Refresh the notes before trying again.",
            },
            { status: 503 },
          );
    },
  );
  const user = userEvent.setup();
  const input = await screen.findByRole("textbox", { name: "Note text" });
  await user.type(input, entered);
  const add = screen.getByRole("button", { name: "Add note" });
  await user.click(add);
  expect(await screen.findByText("Enter a valid note.")).toBeVisible();
  expect(input).toHaveFocus();
  expect(input).toHaveAccessibleDescription(/Enter a valid note/);
  expect(input).toHaveValue(entered);
  validation = false;
  await user.click(add);
  expect(
    await screen.findByText("Refresh the notes before trying again."),
  ).toBeVisible();
  expect(input).toHaveValue(entered);
  expect(add).toBeEnabled();
});

it("blocks repeat creation while pending and leaves focus where the user moves it", async () => {
  let finish!: () => void;
  const completion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let submissions = 0;
  renderNotes(
    () => [],
    async () => {
      submissions++;
      await completion;
      return { kind: "created", message: "Note added." };
    },
  );

  const user = userEvent.setup();
  const input = await screen.findByRole("textbox", { name: "Note text" });
  await user.type(input, "A note to keep");
  await user.tab();
  const add = screen.getByRole("button", { name: "Add note" });
  expect(add).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(add).toHaveAttribute("aria-disabled", "true");
  expect(add).toHaveFocus();
  expect(input).toHaveAttribute("readonly");
  await user.keyboard("{Enter}");
  await user.tab();
  const refresh = screen.getByRole("button", { name: "Refresh notes" });
  expect(refresh).toHaveFocus();

  await act(async () => finish());
  expect(await screen.findByText("Note added.")).toBeVisible();
  expect(input).toHaveValue("");
  expect(refresh).toHaveFocus();
  expect(submissions).toBe(1);
});

it("keeps adjacent actions available during deletion and restores focus after revalidation", async () => {
  let notes = [
    { id: "first", content: "First note" },
    { id: "second", content: "Second note" },
  ];
  let finish!: () => void;
  const ongoing = new Promise<void>((resolve) => {
    finish = resolve;
  });
  renderNotes(
    () => notes,
    async ({ request }) => {
      const id = (await request.formData()).get("id");
      expect(id).toBe("first");
      await ongoing;
      notes = notes.filter((note) => note.id !== id);
      return { kind: "deleted", id, message: "Note deleted." };
    },
  );
  const user = userEvent.setup();
  const remove = await screen.findByRole("button", {
    name: "Delete note “First note”",
  });
  await user.click(remove);
  const first = screen.getAllByRole("listitem")[0];
  expect(within(first).getByRole("button")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByRole("button", { name: "Delete note “Second note”" }),
  ).not.toHaveAttribute("aria-disabled");
  expect(screen.getByRole("button", { name: "Add note" })).toBeEnabled();
  await act(async () => finish());
  expect(await screen.findByText("Note deleted.")).toBeVisible();
  expect(screen.queryByText("First note")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Note text" })).toHaveFocus();
});
