import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({
  viewport: { width: 320, height: 700 },
  reducedMotion: "reduce",
});

test("creates and deletes a shared note across real reads at enlarged mobile size", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const marker = `<strong>${randomUUID()}${"longword".repeat(28)}</strong>`;
  const response = await page.goto("/notes");
  expect(response?.status()).toBe(200);
  expect(await response?.text()).toContain("No notes yet");
  await expect(
    page.getByText("These notes are public.", { exact: false }),
  ).toBeVisible();
  let fixtureId: string | undefined;

  try {
    await page.locator("html").evaluate((element) => {
      element.style.fontSize = "200%";
    });
    const textbox = page.getByRole("textbox", { name: "Note text" });
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: "Blueprint home" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(textbox).toBeFocused();
    await textbox.fill(" ".repeat(6));
    await textbox.press("Enter");
    await expect(textbox).toHaveAttribute("aria-invalid", "true");
    await expect(textbox).toHaveValue(" ".repeat(6));
    await expect(textbox).toBeFocused();

    const oversized = "文".repeat(1_000);
    await textbox.fill(oversized);
    await textbox.press("Enter");
    await expect(textbox).toHaveAttribute("aria-invalid", "true");
    await expect(textbox).toHaveValue(oversized);
    await expect(
      page.getByText("No notes yet.", { exact: false }),
    ).toBeVisible();

    const draft = " ".repeat(6);
    await textbox.fill(draft);
    const documentPost = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/notes" &&
        response.request().method() === "POST",
    );
    await textbox.evaluate((element) => {
      if (!(element instanceof HTMLInputElement) || !element.form) {
        throw new Error("Expected the note input to belong to its form.");
      }
      // Submit through the browser's document path, before Router interception.
      element.form.submit();
    });
    expect((await documentPost).status()).toBe(400);
    await page.waitForLoadState("load");
    await expect(textbox).toHaveValue(draft);
    await expect(textbox).toHaveAttribute("aria-invalid", "true");

    await textbox.fill(marker);
    const add = page.getByRole("button", { name: "Add note" });
    await page.keyboard.press("Tab");
    await expect(add).toBeFocused();
    const correction = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/notes.data" &&
        response.request().method() === "POST",
    );
    await page.keyboard.press("Enter");
    expect((await correction).status()).toBe(201);
    await expect(page.getByText("Note added.", { exact: true })).toBeVisible();
    await expect.soft(add).toBeFocused();
    await expect(textbox).toHaveValue("");
    const row = page.getByRole("listitem").filter({ hasText: marker });
    await expect(row).toHaveCount(1);
    fixtureId = await row.locator('input[name="id"]').inputValue();
    await expect(row.locator("strong")).toHaveCount(0);

    const fresh = await context.newPage();
    try {
      const persisted = await fresh.goto("/notes");
      expect(await persisted?.text()).toContain("&lt;strong&gt;");
      await expect(fresh.getByRole("listitem")).toHaveCount(1);
      await expect(fresh.getByText(marker, { exact: true })).toBeVisible();
    } finally {
      await fresh.close();
    }

    await page.reload();
    await page.locator("html").evaluate((element) => {
      element.style.fontSize = "200%";
    });
    const remove = row.getByRole("button", { name: /^Delete note/ });
    await expect(remove).toBeVisible();
    const layout = await remove.evaluate((element) => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      transition: getComputedStyle(element).transitionDuration,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.transition).toBe("0s");
    await remove.focus();
    await expect(remove).toBeFocused();
    const focus = await remove.evaluate((element) => {
      const {
        outlineStyle,
        outlineWidth,
        outlineColor,
        backgroundColor,
        color,
      } = getComputedStyle(element);
      return {
        outlineStyle,
        outlineWidth,
        outlineColor,
        backgroundColor,
        color,
      };
    });
    expect(focus.outlineStyle).toBe("solid");
    expect(parseFloat(focus.outlineWidth)).toBeGreaterThanOrEqual(2);
    expect(
      contrast(focus.outlineColor, focus.backgroundColor),
    ).toBeGreaterThanOrEqual(3);
    expect(contrast(focus.color, focus.backgroundColor)).toBeGreaterThanOrEqual(
      4.5,
    );
    await remove.press("Enter");
    await expect(row).toHaveCount(0);
    await expect(
      page.getByText("Note deleted.", { exact: true }),
    ).toBeVisible();
    await expect(textbox).toBeFocused();
    await expect(
      page.getByText("No notes yet.", { exact: false }),
    ).toBeVisible();
    await page.reload();
    await expect(row).toHaveCount(0);
  } finally {
    const cleanupPage = await request.get("/notes");
    if (!fixtureId) {
      const document = await cleanupPage.text();
      const token = marker.match(/[0-9a-f-]{36}/)?.[0];
      if (token && document.includes(token)) {
        await page.goto("/notes");
        fixtureId = await page
          .getByRole("listitem")
          .filter({ hasText: marker })
          .locator('input[name="id"]')
          .inputValue();
      }
    }
    if (fixtureId && baseURL) {
      const cleaned = await request.post("/notes", {
        headers: { Origin: baseURL },
        form: { intent: "delete", id: fixtureId },
      });
      expect(cleaned.status()).toBe(200);
    }
  }
});

function contrast(first: string, second: string) {
  function luminance(color: string) {
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!match) throw new Error("Expected an opaque computed RGB color.");
    const linear = (value: string) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * linear(match[1]) +
      0.7152 * linear(match[2]) +
      0.0722 * linear(match[3])
    );
  }

  const light = Math.max(luminance(first), luminance(second));
  const dark = Math.min(luminance(first), luminance(second));
  return (light + 0.05) / (dark + 0.05);
}
