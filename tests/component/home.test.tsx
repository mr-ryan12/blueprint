import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import Home from "../../app/routes/home";

it("introduces the starter in the primary content landmark", () => {
  render(<Home loaderData={{ exampleNotesEnabled: false }} />);

  const main = within(screen.getByRole("main"));
  expect(
    main.getByRole("heading", { level: 1, name: "Blueprint" }),
  ).toBeVisible();
  expect(
    main.getByText("A full-stack starter kit for React Router applications."),
  ).toBeVisible();
  expect(main.queryByRole("link", { name: "Example notes" })).toBeNull();
});

it("links to notes when the server enables the example", () => {
  render(
    <MemoryRouter>
      <Home loaderData={{ exampleNotesEnabled: true }} />
    </MemoryRouter>,
  );

  expect(screen.getByRole("link", { name: "Example notes" })).toHaveAttribute(
    "href",
    "/notes",
  );
});
