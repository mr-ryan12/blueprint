import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import Home from "../../app/routes/home";

it("introduces the starter in the primary content landmark", () => {
  render(<Home />);

  const main = within(screen.getByRole("main"));
  expect(
    main.getByRole("heading", { level: 1, name: "Blueprint" }),
  ).toBeVisible();
  expect(
    main.getByText("A full-stack starter kit for React Router applications."),
  ).toBeVisible();
});
