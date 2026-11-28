import { describe, expect, it } from "vitest";
import { readNoteMutation } from "../../app/features/example-notes/notes-request.server";
import { noteRequestByteLimit } from "../../app/features/example-notes/notes.validation";

const origin = "https://notes.example";

function notesRequest(
  body: string | ReadableStream<Uint8Array>,
  headers?: HeadersInit,
) {
  return new Request(`${origin}/notes`, {
    method: "POST",
    body,
    ...(typeof body === "string" ? {} : { duplex: "half" }),
    headers: headers ?? {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
}

describe("native notes request", () => {
  it("decodes one bounded form", async () => {
    await expect(
      readNoteMutation(
        notesRequest("intent=create&content=Hello+%26+%F0%9F%99%82"),
        origin,
      ),
    ).resolves.toEqual({ kind: "create", content: "Hello & 🙂" });
  });

  it("rejects unsupported methods and origins before body access", async () => {
    const foreign = notesRequest("intent=create&content=safe", {
      Origin: `${origin}/`,
    });
    await expect(readNoteMutation(foreign, origin)).resolves.toEqual({
      kind: "rejected",
      status: 403,
    });
    expect(foreign.bodyUsed).toBe(false);
    await expect(
      readNoteMutation(new Request(origin, { method: "PUT" }), origin),
    ).resolves.toEqual({ kind: "rejected", status: 405 });
  });

  it.each([["%C0%AF"], ["%FF"], ["abc%"]])(
    "rejects malformed escapes (%s)",
    async (value) => {
      await expect(
        readNoteMutation(
          notesRequest(`intent=create&content=${value}`),
          origin,
        ),
      ).resolves.toEqual({ kind: "rejected", status: 400 });
    },
  );

  it("enforces the declared limit and verifies actual bytes independently", async () => {
    const headers = (size: number) => ({
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": String(size),
    });
    const declared = notesRequest("", headers(noteRequestByteLimit + 1));
    await expect(readNoteMutation(declared, origin)).resolves.toEqual({
      kind: "rejected",
      status: 413,
    });
    expect(declared.bodyUsed).toBe(false);

    const chunks = [new Uint8Array(noteRequestByteLimit), Uint8Array.of(10)];
    let consumed = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks[consumed++];
          if (chunk) controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    await expect(
      readNoteMutation(notesRequest(stream), origin),
    ).resolves.toEqual({ kind: "rejected", status: 413 });
    expect(consumed).toBe(2);
  });

  it("accepts exactly the byte limit and rejects a mismatched declaration", async () => {
    const prefix = "intent=create&content=valid";
    const padded = prefix.padEnd(noteRequestByteLimit, " ");
    await expect(
      readNoteMutation(notesRequest(padded), origin),
    ).resolves.toEqual({
      kind: "create",
      content: "valid",
    });
    await expect(
      readNoteMutation(
        notesRequest(prefix, {
          Origin: origin,
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": String(prefix.length + 1),
        }),
        origin,
      ),
    ).resolves.toEqual({ kind: "rejected", status: 400 });
  });
});
