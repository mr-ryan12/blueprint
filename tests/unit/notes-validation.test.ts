import { describe, expect, it } from "vitest";
import {
  noteContentLimit,
  noteContentSchema,
  parseNoteMutation,
} from "../../app/features/example-notes/notes.validation";

describe("public notes validation", () => {
  it("matches the database character bound with supplementary text", () => {
    const boundary = "🪴".repeat(noteContentLimit);
    expect(noteContentSchema.parse(` ${boundary} `)).toBe(boundary);
    expect(noteContentSchema.safeParse(boundary + "🪴").success).toBe(false);
    expect(noteContentSchema.safeParse("a\0b").success).toBe(false);
    expect(noteContentSchema.safeParse(" \t\n").success).toBe(false);
  });

  it.each([
    "",
    "intent=create",
    "intent=create&intent=create&content=note",
    "intent=create&content=one&content=two",
    "intent=create&content=one&id=extra",
    "intent=delete",
    "intent=delete&id=short",
    "intent=other&content=note",
  ])("rejects incomplete or ambiguous fields (%s)", (form) => {
    expect(parseNoteMutation(new URLSearchParams(form))).toEqual({
      kind: "invalid",
    });
  });

  it("accepts a previously stored UUID and reports blank content distinctly", () => {
    const id = "12345678-1234-1234-1234-123456789abc";
    expect(
      parseNoteMutation(new URLSearchParams({ intent: "delete", id })),
    ).toEqual({
      kind: "delete",
      id,
    });
    expect(
      parseNoteMutation(
        new URLSearchParams({ intent: "create", content: " " }),
      ),
    ).toEqual({
      kind: "invalid-content",
      content: " ",
    });
  });
});
