import { noteRequestByteLimit, parseNoteMutation } from "./notes.validation";
const supportedContentType =
  /^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i;

type RequestRejection = 400 | 403 | 405 | 413 | 415;

function reject(status: RequestRejection) {
  return { kind: "rejected", status } as const;
}

export async function readNoteMutation(request: Request, origin: string) {
  if (request.method !== "POST") return reject(405);
  if (request.headers.get("Origin") !== origin) return reject(403);

  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return reject(400);
    if (Number(declared) > noteRequestByteLimit) return reject(413);
  }

  if (
    !supportedContentType.test(request.headers.get("Content-Type") ?? "") ||
    request.headers.has("Content-Encoding")
  ) {
    return reject(415);
  }
  if (request.body === null) return reject(400);

  const reader = request.body.getReader();
  const bytes = new Uint8Array(noteRequestByteLimit);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - offset) return reject(413);
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (declared !== null && Number(declared) !== offset) return reject(400);

    // Reject malformed percent escapes and UTF-8 instead of substituting text.
    const form = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes.subarray(0, offset));
    const fields = new URLSearchParams();
    for (const pair of form.split("&")) {
      const separator = pair.indexOf("=");
      if (separator === -1) return reject(400);
      const name = decodeURIComponent(
        pair.slice(0, separator).replaceAll("+", " "),
      );
      const value = decodeURIComponent(
        pair.slice(separator + 1).replaceAll("+", " "),
      );
      fields.append(name, value);
    }
    return parseNoteMutation(fields);
  } catch {
    return reject(400);
  } finally {
    // Cancelling the adapter stream destroys the HTTP socket before a response
    // can be sent. Stop pulling and let the response close an oversized upload.
    reader.releaseLock();
  }
}
