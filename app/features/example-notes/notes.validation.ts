import { z } from "zod";

export const noteContentLimit = 500;
// A worst-case 500-code-point note takes 6,000 URL-encoded bytes.
export const noteRequestByteLimit = 8_192;

export const noteContentError = "Enter a note between 1 and 500 characters.";

export const noteContentSchema = z
  .string()
  .trim()
  .refine(
    (content) =>
      /[^\p{White_Space}]/u.test(content) &&
      !content.includes("\0") &&
      Array.from(content).length <= noteContentLimit,
    noteContentError,
  );

const noteIdSchema = z.guid();

export function parseNoteMutation(fields: URLSearchParams) {
  const intents = fields.getAll("intent");
  const intent = intents[0];
  if (intents.length !== 1 || (intent !== "create" && intent !== "delete")) {
    return { kind: "invalid" } as const;
  }

  const field = intent === "create" ? "content" : "id";
  const values = fields.getAll(field);
  if (fields.size !== 2 || values.length !== 1) {
    return { kind: "invalid" } as const;
  }

  if (intent === "create") {
    const content = values[0];
    const result = noteContentSchema.safeParse(content);
    return result.success
      ? ({ kind: "create", content: result.data } as const)
      : ({ kind: "invalid-content", content } as const);
  }

  const result = noteIdSchema.safeParse(values[0]);
  return result.success
    ? ({ kind: "delete", id: result.data } as const)
    : ({ kind: "invalid" } as const);
}
